// Spyglass: movies and shows, ranked head to head. Pure, so the rank card in
// the browser and the tests share it. spyglass_place in the database replays
// the same search before it moves anything.

export type MediaType = "movie" | "tv";
export const LISTS: Record<MediaType, string> = { movie: "Movies", tv: "Shows" };
export const isMediaType = (s: unknown): s is MediaType => s === "movie" || s === "tv";

export type Result = "better" | "worse" | "too_close";
export type Pick = { against: string; result: Result };

/**
 * Where a new title goes in a list (best first), by binary search: the id to
 * compare it with next, or once the picks settle it, its index.
 * left is the most picks still to come.
 */
export function nextStep(ids: string[], picks: Pick[]): { against: string; left: number } | { index: number } {
  let lo = 0;
  let hi = ids.length;
  for (const { result } of picks) {
    const mid = Math.floor((lo + hi) / 2);
    if (result === "better") hi = mid;
    else if (result === "worse") lo = mid + 1;
    else lo = hi = mid; // directly above the one it's close to
  }
  if (lo >= hi) return { index: lo };
  return { against: ids[Math.floor((lo + hi) / 2)], left: Math.ceil(Math.log2(hi - lo + 1)) };
}

/** With only a few titles a score of 0.0 looks harsh and means nothing. */
export const SCORES_FROM = 10;

/** 10.0 for the top of the list down to 0.0 for the bottom, or null while the list is short. */
export const scoreOf = (position: number, size: number): string | null =>
  size < SCORES_FROM ? null : ((10 * (size - position)) / (size - 1)).toFixed(1);

/** Picks from the browser: anything but a short list of well-formed ones is null. */
export function readPicks(value: unknown): Pick[] | null {
  if (!Array.isArray(value) || value.length > 40) return null;
  const ok = value.every((p) => isId(p?.against) && ["better", "worse", "too_close"].includes(p?.result));
  return ok ? value.map((p) => ({ against: p.against, result: p.result })) : null;
}

export const isId = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s);

export const poster = (path: string | null, width: 92 | 185 | 342) => (path ? `https://image.tmdb.org/t/p/w${width}${path}` : null);
