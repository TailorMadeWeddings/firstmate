// What the script on the Plex Mac (scripts/plex-sync.mjs) sends to /api/plex,
// and saving it. Server only.
import type { SupabaseClient } from "@supabase/supabase-js";
import { dayKey } from "./logbook.ts";
import type { MediaType } from "./spyglass.ts";
import { TmdbError, exactMatch, findByOtherId, saveTitle, searchTitles } from "./tmdb.ts";

export type PlexEvent = {
  /** Plex's own id for the history entry. */
  id: string;
  account: number;
  /** When it was watched, in seconds since 1970. */
  at: number;
  media_type: MediaType;
  /** The movie's name, or the show's. */
  name: string;
  year: number | null;
  tmdb: number | null;
  imdb: string | null;
  tvdb: string | null;
  season: number | null;
  episode: number | null;
};
export type PlexBatch = {
  accounts: { id: number; name: string }[];
  events: PlexEvent[];
  /** The cursor this run started from, so a run overtaken by a change of accounts is noticed. */
  since: string | null;
  done: boolean;
  problem: string | null;
};

export const MAX_EVENTS = 200;

const whole = (v: unknown, min: number, max: number) => (typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max ? v : null);
const words = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const list = (v: unknown): Record<string, unknown>[] | null => (v === undefined ? [] : Array.isArray(v) && v.every((x) => x && typeof x === "object") ? v : null);

/** The script's message, checked, or what's wrong with it. */
export function readBatch(body: unknown, now = Date.now()): PlexBatch | string {
  if (!body || typeof body !== "object") return "Send a JSON object.";
  const b = body as Record<string, unknown>;
  const accounts = list(b.accounts);
  const events = list(b.events);
  if (!accounts || accounts.length > 200) return "accounts should be a list.";
  if (!events || events.length > MAX_EVENTS) return `events should be a list of up to ${MAX_EVENTS}.`;
  const out: PlexBatch = {
    accounts: [],
    events: [],
    since: typeof b.since === "string" && !Number.isNaN(Date.parse(b.since)) ? b.since : null,
    done: b.done === true,
    problem: words(b.problem, 300),
  };
  for (const a of accounts) {
    const id = whole(a.id, 0, Number.MAX_SAFE_INTEGER);
    const name = words(a.name, 100);
    if (id === null || !name) return "Each account needs an id and a name.";
    out.accounts.push({ id, name });
  }
  for (const e of events) {
    const id = words(e.id, 200);
    const account = whole(e.account, 0, Number.MAX_SAFE_INTEGER);
    const at = whole(e.at, 946_684_800, Math.floor(now / 1000) + 86_400);
    const name = words(e.name, 300);
    const media_type = e.media_type === "movie" || e.media_type === "tv" ? e.media_type : null;
    if (!id || account === null || at === null || !name || !media_type) return `Event ${id ?? "?"} is missing its id, account, time, name or type.`;
    out.events.push({
      id, account, at, media_type, name,
      year: whole(e.year, 1870, 2200),
      tmdb: whole(e.tmdb, 1, 2 ** 31 - 1),
      imdb: typeof e.imdb === "string" && /^tt\d{5,12}$/.test(e.imdb) ? e.imdb : null,
      tvdb: typeof e.tvdb === "string" && /^\d{1,12}$/.test(e.tvdb) ? e.tvdb : null,
      season: whole(e.season, 0, 100_000),
      episode: whole(e.episode, 0, 100_000),
    });
  }
  return out;
}

/** Tries something with TMDB; a title it doesn't have is null, but TMDB being down stops the batch, to be sent again. */
async function orMissing<T>(attempt: Promise<T>): Promise<T | null> {
  try {
    return await attempt;
  } catch (e) {
    if (e instanceof TmdbError && e.status === 404) return null;
    throw e;
  }
}

/** The title here for something Plex played, added if it's new. One TMDB can't place is kept by name for a Captain to match. */
async function titleFor(db: SupabaseClient, household: string, e: PlexEvent): Promise<string> {
  const byTmdb = async (tmdb: number | null): Promise<string | null> => {
    if (!tmdb) return null;
    const { data, error } = await db.from("titles").select("id").eq("household_id", household).eq("media_type", e.media_type).eq("tmdb_id", tmdb).maybeSingle();
    if (error) throw error;
    return data?.id ?? orMissing(saveTitle(db, household, e.media_type, tmdb));
  };
  const byId =
    (await byTmdb(e.tmdb)) ??
    (e.imdb && (await byTmdb(await orMissing(findByOtherId(e.media_type, "imdb_id", e.imdb))))) ??
    (e.tvdb && (await byTmdb(await orMissing(findByOtherId(e.media_type, "tvdb_id", e.tvdb)))));
  if (byId) return byId;

  const name = { household_id: household, media_type: e.media_type, name: e.name, year: e.year ?? 0 };
  const known = await db.from("plex_names").select("title_id").match(name).maybeSingle();
  if (known.error) throw known.error;
  if (known.data) return known.data.title_id;
  let id = await byTmdb(exactMatch(await searchTitles(e.name), e.media_type, e.name, e.year));
  if (!id) {
    const { data, error } = await db.from("titles").insert({ household_id: household, media_type: e.media_type, title: e.name, year: e.year }).select("id").single();
    if (error) throw error;
    id = data.id as string;
  }
  const { error } = await db.from("plex_names").insert({ ...name, title_id: id });
  if (error) throw error;
  return id;
}

/** Saves watches (ones already here are left alone) and credits whoever it can. db has the secret key. */
export async function saveEvents(db: SupabaseClient, household: string, events: PlexEvent[]): Promise<number> {
  const titles = new Map<string, string>();
  const keyOf = (e: PlexEvent) => [e.media_type, e.name, e.year, e.tmdb, e.imdb, e.tvdb].join("|");
  // One at a time: two spellings of one title mustn't both add it.
  for (const e of events) if (!titles.has(keyOf(e))) titles.set(keyOf(e), await titleFor(db, household, e));

  const rows = events.map((e) => ({
    household_id: household,
    title_id: titles.get(keyOf(e))!,
    watched_on: dayKey(new Date(e.at * 1000)),
    source_key: `plex:${e.id}@${e.at}`,
    account_id: e.account,
    season: e.season,
    episode: e.episode,
    needs_who: true,
  }));
  const { data, error } = await db.from("watches").upsert(rows, { onConflict: "household_id,source_key", ignoreDuplicates: true }).select("title_id");
  if (error) throw error;
  // Every title in the batch, not just the new rows': if a run was cut off here, sending it again finishes the job.
  for (const id of new Set(titles.values())) {
    const { error } = await db.rpc("spyglass_settle", { p_title: id });
    if (error) throw error;
  }
  return data.length;
}
