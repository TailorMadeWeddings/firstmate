// Titles from The Movie Database (TMDB). Server only: needs TMDB_TOKEN, the
// "API Read Access Token" from themoviedb.org > Settings > API.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MediaType } from "./spyglass.ts";

export type Hit = { tmdb_id: number; media_type: MediaType; title: string; year: number | null; poster_path: string | null };
export type Details = Hit & { runtime: number | null; genres: string[]; overview: string | null };

type Raw = {
  id: number; media_type?: string; title?: string; name?: string; release_date?: string; first_air_date?: string;
  poster_path?: string | null; runtime?: number | null; genres?: { name: string }[]; overview?: string;
};

/** TMDB has no such title (or we may not ask). Anything else is worth trying again later. */
export class TmdbError extends Error {
  status: number;
  constructor(status: number, path: string) {
    super(`TMDB answered ${status} for ${path}`);
    this.status = status;
  }
}

export const tmdbReady = () => !!process.env.TMDB_TOKEN;

async function ask<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  url.search = new URLSearchParams({ language: "en-AU", ...params }).toString();
  const res = await fetch(url, { headers: { Authorization: `Bearer ${process.env.TMDB_TOKEN}`, Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new TmdbError(res.status, path);
  return res.json();
}

/** Movies call it title and release_date, shows name and first_air_date. */
export function toHit(raw: Raw, media_type: MediaType): Hit {
  const year = Number((raw.release_date ?? raw.first_air_date ?? "").slice(0, 4));
  return { tmdb_id: raw.id, media_type, title: raw.title ?? raw.name ?? "Untitled", year: year || null, poster_path: raw.poster_path ?? null };
}

/** Movies and shows matching a name, best first. (TMDB's search brings people too; they're left out.) */
export async function searchTitles(query: string): Promise<Hit[]> {
  const { results } = await ask<{ results: Raw[] }>("/search/multi", { query, include_adult: "false" });
  return results.flatMap((r) => (r.media_type === "movie" || r.media_type === "tv" ? [toHit(r, r.media_type)] : []));
}

export async function titleDetails(media_type: MediaType, id: number): Promise<Details> {
  const raw = await ask<Raw>(`/${media_type}/${id}`);
  return { ...toHit(raw, media_type), runtime: raw.runtime || null, genres: (raw.genres ?? []).map((g) => g.name), overview: raw.overview || null };
}

/** The TMDB id for an IMDb or TVDB one, or null. */
export async function findByOtherId(media_type: MediaType, source: "imdb_id" | "tvdb_id", id: string): Promise<number | null> {
  const found = await ask<{ movie_results: Raw[]; tv_results: Raw[] }>(`/find/${encodeURIComponent(id)}`, { external_source: source });
  return (media_type === "movie" ? found.movie_results : found.tv_results)[0]?.id ?? null;
}

/** The one title with exactly this name (and year, if it's known). Two that fit are a guess, so null. */
export function exactMatch(hits: Hit[], media_type: MediaType, name: string, year: number | null): number | null {
  const plain = (s: string) => s.trim().toLowerCase();
  const fits = hits.filter((h) => h.media_type === media_type && plain(h.title) === plain(name) && (year === null || h.year === year));
  return fits.length === 1 ? fits[0].tmdb_id : null;
}

/** Saves a title's details for a household and returns its id here. db has the secret key. */
export async function saveTitle(db: SupabaseClient, household: string, media_type: MediaType, tmdbId: number): Promise<string> {
  const { data, error } = await db
    .from("titles")
    .upsert({ ...(await titleDetails(media_type, tmdbId)), household_id: household, updated_at: new Date().toISOString() }, { onConflict: "household_id,media_type,tmdb_id" })
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}

/** TMDB's terms allow keeping details for six months: re-reads any older than five. db has the secret key. */
export async function refreshTitles(db: SupabaseClient): Promise<{ refreshed: number; failed: string[] }> {
  const old = new Date(Date.now() - 150 * 86_400_000).toISOString();
  // ponytail: 100 a morning; raise it if a big import ever ages all at once.
  const { data, error } = await db.from("titles").select("id, media_type, tmdb_id, title").not("tmdb_id", "is", null).lt("updated_at", old).order("updated_at").limit(100);
  if (error) throw error;
  const failed: string[] = [];
  for (const t of data as { id: string; media_type: MediaType; tmdb_id: number; title: string }[]) {
    try {
      const { error } = await db.from("titles").update({ ...(await titleDetails(t.media_type, t.tmdb_id)), updated_at: new Date().toISOString() }).eq("id", t.id);
      if (error) throw error;
    } catch (e) {
      failed.push(`${t.title}: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
    }
  }
  return { refreshed: data.length - failed.length, failed };
}
