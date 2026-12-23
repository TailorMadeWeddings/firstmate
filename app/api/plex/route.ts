// New watches from the family's Plex server, posted by scripts/plex-sync.mjs
// on the Plex Mac with its key: Authorization: Bearer fm_…
// Every reply says where to read from next and which accounts to send, so the
// script keeps nothing itself, and ignored accounts' watches never leave Plex.
import { NextResponse } from "next/server";
import { hashKey } from "@/lib/health";
import { readBatch, saveEvents } from "@/lib/plex";
import { createAdminClient } from "@/lib/supabase/admin";
import { tmdbReady } from "@/lib/tmdb";

export const maxDuration = 120;

const reply = (status: number, body: object) => NextResponse.json(body, { status });

export async function POST(request: Request) {
  const key = request.headers.get("authorization")?.match(/^Bearer\s+(fm_[\w-]{20,100})\s*$/i)?.[1];
  if (!key) return reply(401, { error: "Send the key from Spyglass's Plex settings." });
  // The secret key skips row-level security, so the key decides whose household this is.
  const db = createAdminClient();
  const { data: link, error: lookup } = await db.from("plex_links").select("household_id, key_hash, cursor_at").eq("key_hash", hashKey(key)).maybeSingle();
  if (lookup) return failed(lookup);
  if (!link) return reply(401, { error: "That key isn't in use. Make a new one in Spyglass's Plex settings." });
  const household: string = link.household_id;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return reply(400, { error: "The body should be JSON." });
  }
  const batch = readBatch(body);
  if (typeof batch === "string") return reply(400, { error: batch });

  try {
    if (batch.accounts.length) {
      const { error } = await db
        .from("plex_accounts")
        .upsert(batch.accounts.map((a) => ({ household_id: household, account_id: a.id, name: a.name })), { onConflict: "household_id,account_id" });
      if (error) throw error;
    }
    const { data: accounts, error } = await db.from("plex_accounts").select("account_id").eq("household_id", household).neq("mode", "ignore");
    if (error) throw error;
    const follow = accounts.map((a) => Number(a.account_id));

    let since: string | null = link.cursor_at;
    let saved = 0;
    if (batch.events.length) {
      if (!tmdbReady()) return reply(503, { error: "First Mate needs its TMDB token before it can take watches." });
      saved = await saveEvents(db, household, batch.events.filter((e) => follow.includes(e.account)));
      const newest = Math.max(...batch.events.map((e) => e.at)) * 1000;
      const next = since && Date.parse(since) > newest ? since : new Date(newest).toISOString();
      // Only if it's still where this run began: a Captain may just have asked for everything again.
      const update = db.from("plex_links").update({ cursor_at: next }).eq("household_id", household);
      const moved = await (batch.since ? update.eq("cursor_at", batch.since) : update.is("cursor_at", null)).select("cursor_at");
      if (moved.error) throw moved.error;
      if (!moved.data.length) return reply(409, { error: "The accounts were changed part-way. The next run starts again." });
      since = moved.data[0].cursor_at;
    }
    if (batch.done || batch.problem) {
      const { error } = await db
        .from("plex_links")
        .update(batch.problem ? { problem: batch.problem } : { problem: null, last_synced_at: new Date().toISOString() })
        .eq("household_id", household);
      if (error) throw error;
    }
    return reply(200, { since, follow, saved });
  } catch (e) {
    return failed(e);
  }
}

function failed(error: unknown) {
  console.error(error);
  return reply(500, { error: "First Mate couldn't save that. It'll be sent again." });
}
