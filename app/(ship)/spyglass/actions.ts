"use server";

// Adding, placing and removing titles. Title details are fetched from TMDB and
// saved with the secret key; the lists change only through the database's
// spyglass_ functions, called as the signed-in person, which check whose list
// it is and that the picks still fit it.
import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { hashKey } from "@/lib/health";
import { dayKey } from "@/lib/logbook";
import { isPersonKey, personColumns } from "@/lib/medical";
import { currentCrew } from "@/lib/players";
import { type MediaType, isId, isMediaType, readPicks } from "@/lib/spyglass";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { saveTitle } from "@/lib/tmdb";
import { canRank, currentPlexOwner } from "./data";

type Result = string | null;

const NOT_YOURS = "You can only change your own list. Captains can change the children's.";
const FAILED = "Couldn't save that. Try again.";

const args = (who: Parameters<typeof personColumns>[0], title: string) => {
  const { profile_id, dependent_id } = personColumns(who);
  return { p_title: title, p_profile: profile_id, p_dependent: dependent_id };
};

/** The day from a form: null when it's left blank, undefined when it isn't a day that has happened. */
function readDay(form: FormData): string | null | undefined {
  const day = String(form.get("watched_on") ?? "");
  if (!day) return null;
  const real = /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
  return real && day >= "1900-01-01" && day <= dayKey(new Date()) ? day : undefined;
}

/** Records that someone has seen a title already in Spyglass, then goes on to rank it if it isn't yet. */
async function seen(who: string, titleId: string, day: string | null): Promise<Result> {
  const member = await currentCrew();
  if (!canRank(member, who)) return NOT_YOURS;
  const supabase = await createClient();
  const { data: position, error } = await supabase.rpc("spyglass_add", { ...args(who, titleId), p_watched_on: day });
  if (error) {
    console.error(error);
    return FAILED;
  }
  revalidatePath("/spyglass", "layout");
  redirect(position ? `/spyglass/title/${titleId}?who=${who}` : `/spyglass/rank/${titleId}?who=${who}`);
}

/** From the search: saves the title's details, then adds it. */
export async function addTitle(who: string, mediaType: MediaType, tmdbId: number, _: Result, form: FormData): Promise<Result> {
  const member = await currentCrew();
  if (!canRank(member, who)) return NOT_YOURS;
  if (!isMediaType(mediaType) || !Number.isSafeInteger(tmdbId) || tmdbId < 1) return FAILED;
  const day = readDay(form);
  if (day === undefined) return "Pick a day that's already happened, or leave it blank.";
  let id: string;
  try {
    id = await saveTitle(createAdminClient(), member.householdId, mediaType, tmdbId);
  } catch (e) {
    console.error(e);
    return "Couldn't get that title's details. Try again.";
  }
  return seen(who, id, day);
}

/** From a title's page: someone else saw it too, or saw it again. */
export async function addWatch(titleId: string, _: Result, form: FormData): Promise<Result> {
  if (!isId(titleId)) return FAILED;
  const day = readDay(form);
  if (day === undefined) return "Pick a day that's already happened, or leave it blank.";
  return seen(String(form.get("who") ?? ""), titleId, day);
}

/** The finished picks from the rank card. Returns the title's new position, or what went wrong. */
export async function placeTitle(who: string, titleId: string, picks: unknown): Promise<{ position: number } | { problem: string }> {
  const member = await currentCrew();
  if (!canRank(member, who)) return { problem: NOT_YOURS };
  const checked = readPicks(picks);
  if (!isId(titleId) || !checked) return { problem: FAILED };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("spyglass_place", { ...args(who, titleId), p_picks: checked });
  if (error) {
    if (error.code === "PT409") {
      revalidatePath("/spyglass", "layout"); // so starting again uses the list as it is now
      return { problem: "The list changed while you were picking. Start again." };
    }
    console.error(error);
    return { problem: FAILED };
  }
  revalidatePath("/spyglass", "layout");
  return { position: data as number };
}

/** Puts off ranking a title for a week. */
export async function skipTitle(who: string, titleId: string, list: MediaType): Promise<Result> {
  const member = await currentCrew();
  if (!canRank(member, who)) return NOT_YOURS;
  const supabase = await createClient();
  const { error } = await supabase.rpc("spyglass_skip", args(who, titleId));
  if (error) {
    console.error(error);
    return FAILED;
  }
  revalidatePath("/spyglass", "layout");
  redirect(`/spyglass?who=${who}&list=${list === "tv" ? "tv" : "movie"}`);
}

export async function removeTitle(who: string, titleId: string, list: MediaType): Promise<Result> {
  const member = await currentCrew();
  if (!canRank(member, who)) return NOT_YOURS;
  const supabase = await createClient();
  const { error } = await supabase.rpc("spyglass_remove", args(who, titleId));
  if (error) {
    console.error(error);
    return FAILED;
  }
  revalidatePath("/spyglass", "layout");
  redirect(`/spyglass?who=${who}&list=${list === "tv" ? "tv" : "movie"}`);
}

// ---------- Plex: Captains only. The database checks that too. ----------

/** Who watched a title on the shared account. For a show it's remembered for later episodes. */
async function saveWho(titleId: string, people: string[]): Promise<Result> {
  const member = await currentCrew();
  if (member.role !== "owner") return "Only Captains can say who watched.";
  if (!isId(titleId) || !people.every((p) => isPersonKey(p))) return FAILED;
  const ids = (kind: string) => people.filter((p) => p.startsWith(kind)).map((p) => p.slice(2));
  const supabase = await createClient();
  const { error } = await supabase.rpc("spyglass_who", { p_title: titleId, p_profiles: ids("p:"), p_dependents: ids("d:") });
  if (error) {
    console.error(error);
    return FAILED;
  }
  revalidatePath("/spyglass", "layout");
  return null;
}

export async function answerWho(titleId: string, _: Result, form: FormData): Promise<Result> {
  const people = form.getAll("who").map(String);
  if (people.length === 0) return "Tick who watched it, or choose Not us.";
  return saveWho(titleId, people);
}

export async function answerNotUs(titleId: string): Promise<Result> {
  return saveWho(titleId, []);
}

/** From a show's page: nobody ticked means nobody from now on. */
export async function changeRegulars(titleId: string, _: Result, form: FormData): Promise<Result> {
  return saveWho(titleId, form.getAll("who").map(String));
}

/** A new key for the Plex Mac, shown once. The old one stops working; what's been synced stays. */
export async function makePlexKey(): Promise<{ key: string } | { error: string }> {
  const member = await currentPlexOwner();
  const key = `fm_${randomBytes(32).toString("base64url")}`;
  const supabase = await createClient();
  const { error } = await supabase
    .from("plex_links")
    .upsert({ household_id: member.householdId, key_hash: hashKey(key), created_at: new Date().toISOString(), problem: null }, { onConflict: "household_id" });
  if (error) {
    console.error(error);
    return { error: FAILED };
  }
  revalidatePath("/spyglass/plex");
  return { key };
}

/** Whose a Plex account is: "ignore", "shared", or a person's key. */
export async function setAccount(accountId: number, _: Result, form: FormData): Promise<Result> {
  const member = await currentPlexOwner();
  const choice = String(form.get("choice") ?? "");
  const person = isPersonKey(choice) ? personColumns(choice) : { profile_id: null, dependent_id: null };
  if (!isPersonKey(choice) && choice !== "ignore" && choice !== "shared") return FAILED;
  const supabase = await createClient();
  const { error } = await supabase.rpc("spyglass_plex_account", {
    p_household: member.householdId,
    p_account: accountId,
    p_mode: isPersonKey(choice) ? "personal" : choice,
    p_profile: person.profile_id,
    p_dependent: person.dependent_id,
  });
  if (error) {
    console.error(error);
    return FAILED;
  }
  revalidatePath("/spyglass", "layout");
  return null;
}

/** What a title Plex could only name really is. */
export async function matchTitle(titleId: string, tmdbId: number): Promise<Result> {
  const member = await currentPlexOwner();
  if (!isId(titleId) || !Number.isSafeInteger(tmdbId) || tmdbId < 1) return FAILED;
  // Read as the Captain, so it can only be one of their household's.
  const supabase = await createClient();
  const { data: old } = await supabase.from("titles").select("media_type").eq("id", titleId).is("tmdb_id", null).maybeSingle();
  if (!old) return "That one's already matched.";
  try {
    const db = createAdminClient();
    const found = await saveTitle(db, member.householdId, old.media_type, tmdbId);
    const { error } = await db.rpc("spyglass_match", { p_old: titleId, p_new: found });
    if (error) throw error;
  } catch (e) {
    console.error(e);
    return FAILED;
  }
  revalidatePath("/spyglass", "layout");
  redirect("/spyglass/plex");
}
