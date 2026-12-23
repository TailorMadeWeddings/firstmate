// Loading Spyglass. Reads go through the signed-in user's client, so
// row-level security decides what they see (crew only; Guests see nothing).
import { notFound } from "next/navigation";
import { type PersonKey, isPersonKey } from "@/lib/medical";
import { type Member, canSeeConstitution, currentMember } from "@/lib/players";
import type { MediaType } from "@/lib/spyglass";
import { createClient } from "@/lib/supabase/server";
import { type CrewMember, loadCrew } from "../logbook/data";

export type Title = {
  id: string; media_type: MediaType; title: string; year: number | null; poster_path: string | null;
};
export type FullTitle = Title & { runtime: number | null; genres: string[]; overview: string | null };
export type Listed = Title & { position: number };

const must = <T,>({ data, error }: { data: unknown; error: unknown }): T => {
  if (error) throw error;
  return data as T;
};

const TITLE = "id, media_type, title, year, poster_path";

/** Everyone with a list (not Guests), and whose is being looked at: ?who= if it's one of them, or your own. */
export async function loadWho(member: Member, who: string | undefined): Promise<{ people: CrewMember[]; person: CrewMember }> {
  const people = (await loadCrew(member.householdId)).filter((c) => c.label !== "Visitor");
  const person = people.find((p) => p.key === who) ?? people.find((p) => p.key === `p:${member.id}`)!;
  return { people, person };
}

/** You rank for yourself, and Captains for the children. The database checks again. */
export const canRank = (member: Member, key: string): key is PersonKey =>
  isPersonKey(key) && (key === `p:${member.id}` || (member.role === "owner" && key.startsWith("d:")));

/** One person's list, best first, and what they've seen but not ranked yet, newest first (skipped: put off for now). */
export async function loadList(personId: string, list: MediaType): Promise<{ ranked: Listed[]; waiting: Title[]; skipped: Title[] }> {
  const supabase = await createClient();
  type Row = { position: number | null; snoozed_until: string | null; titles: Title };
  // ponytail: Supabase stops at 1000 rows; page through if anyone ever has more than that in one list.
  const rows = must<Row[]>(
    await supabase
      .from("rankings")
      .select(`position, snoozed_until, titles(${TITLE})`)
      .eq("person", personId)
      .eq("list", list)
      .order("position", { nullsFirst: false })
      .order("added_at", { ascending: false }),
  );
  const later = (r: Row) => !!r.snoozed_until && Date.parse(r.snoozed_until) > Date.now();
  return {
    ranked: rows.flatMap((r) => (r.position ? [{ ...r.titles, position: r.position }] : [])),
    waiting: rows.flatMap((r) => (r.position || later(r) ? [] : [r.titles])),
    skipped: rows.flatMap((r) => (!r.position && later(r) ? [r.titles] : [])),
  };
}

export async function loadTitle(id: string): Promise<FullTitle | null> {
  const supabase = await createClient();
  return must<FullTitle | null>(await supabase.from("titles").select(`${TITLE}, runtime, genres, overview`).eq("id", id).maybeSingle());
}

/** Who has seen a title: their place in their own list (of how many), how often, and the latest days. Keyed by person id. */
export async function loadSeenBy(title: Title): Promise<Map<string, { position: number | null; size: number; times: number; days: string[] }>> {
  const supabase = await createClient();
  const [rankings, watches] = await Promise.all([
    supabase.from("rankings").select("person, position").eq("title_id", title.id),
    supabase.from("spyglass_seen").select("person, times, days").eq("title_id", title.id),
  ]);
  const seen = must<{ person: string; position: number | null }[]>(rankings);
  const watched = must<{ person: string; times: number; days: string[] }[]>(watches);
  const sizes = await Promise.all(
    seen.map(async ({ person }) => {
      const { count, error } = await supabase.from("rankings").select("person", { count: "exact", head: true }).eq("person", person).eq("list", title.media_type).not("position", "is", null);
      if (error) throw error;
      return count ?? 0;
    }),
  );
  return new Map(
    seen.map((r, i) => {
      const w = watched.find((w) => w.person === r.person);
      return [r.person, { position: r.position, size: sizes[i], times: w?.times ?? 0, days: w?.days ?? [] }];
    }),
  );
}

// ---------- Plex ----------

export type Waiting = {
  title_id: string; media_type: MediaType; title: string; year: number | null; poster_path: string | null; times: number; first_on: string; last_on: string;
};

/** Titles Plex says were watched, waiting for a Captain to say by whom (matched), or what they are (not). Latest first. */
export async function loadWaiting(matched: boolean): Promise<Waiting[]> {
  const supabase = await createClient();
  return must<Waiting[]>(
    await supabase
      .from("spyglass_waiting")
      .select("title_id, media_type, title, year, poster_path, times, first_on, last_on")
      .eq("matched", matched)
      .order("last_on", { ascending: false })
      .order("title"),
  );
}

/** Who a show's episodes on the shared account go to: person ids, or null if nobody has been asked. */
export async function loadRegulars(titleId: string): Promise<string[] | null> {
  const supabase = await createClient();
  const [title, regulars] = await Promise.all([
    supabase.from("titles").select("who_known").eq("id", titleId).maybeSingle(),
    supabase.from("show_regulars").select("person").eq("title_id", titleId),
  ]);
  return must<{ who_known: boolean } | null>(title)?.who_known ? must<{ person: string }[]>(regulars).map((r) => r.person) : null;
}

/** A Captain on their own device: Plex's settings and key. Anyone else gets a 404. */
export async function currentPlexOwner(): Promise<Member> {
  const member = await currentMember();
  if (member.role !== "owner" || !(await canSeeConstitution(member))) notFound();
  return member;
}

export type PlexLink = { cursor_at: string | null; last_synced_at: string | null; problem: string | null; created_at: string };
export type PlexAccount = { account_id: number; name: string; mode: "ignore" | "shared" | "personal"; profile_id: string | null; dependent_id: string | null };

export async function loadPlex(): Promise<{ link: PlexLink | null; accounts: PlexAccount[] }> {
  const supabase = await createClient();
  const [link, accounts] = await Promise.all([
    supabase.from("plex_links").select("cursor_at, last_synced_at, problem, created_at").maybeSingle(),
    supabase.from("plex_accounts").select("account_id, name, mode, profile_id, dependent_id").order("account_id"),
  ]);
  return { link: must<PlexLink | null>(link), accounts: must<PlexAccount[]>(accounts) };
}
