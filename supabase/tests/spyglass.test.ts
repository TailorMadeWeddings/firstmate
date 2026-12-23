// Spyglass: who sees and changes whose lists, and that placing by picks keeps
// them in order.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Transaction } from "@electric-sql/pglite";
import { type Pick, nextStep } from "../../lib/spyglass.ts";
import { GUEST, HOME, OTHER_HOME, OTHER_OWNER, OUTSIDER, OWNER, TRUSTED, as, count, setup } from "./db.ts";

const KID = "60000000-0000-0000-0000-000000000001";
const NEIGHBOURS_KID = "60000000-0000-0000-0000-000000000002";
const movie = (n: number) => `80000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const SHOW = movie(900);
const NEIGHBOURS_MOVIE = movie(901);

async function spyglass(movies = 60) {
  const db = await setup();
  await db.exec(`
    insert into dependents (id, household_id, display_name) values ('${KID}', '${HOME}', 'Kid'), ('${NEIGHBOURS_KID}', '${OTHER_HOME}', 'Kid');
    insert into titles (id, household_id, tmdb_id, media_type, title)
      select ('80000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, '${HOME}', n, 'movie', 'Movie ' || n from generate_series(1, ${movies}) n;
    insert into titles (id, household_id, tmdb_id, media_type, title) values
      ('${SHOW}', '${HOME}', 1, 'tv', 'Show'), ('${NEIGHBOURS_MOVIE}', '${OTHER_HOME}', 1, 'movie', 'Movie 1');
  `);
  return db;
}

type Who = [profile: string | null, dependent: string | null];
const ME: Who = [OWNER, null];
const add = async (tx: Transaction, title: string, who: Who = ME, on: string | null = null) =>
  (await tx.query<{ p: number | null }>(`select spyglass_add($1, $2, $3, $4) as p`, [title, ...who, on])).rows[0].p;
const place = async (tx: Transaction, title: string, picks: Pick[], who: Who = ME) =>
  (await tx.query<{ p: number }>(`select spyglass_place($1, $2, $3, $4) as p`, [title, ...who, JSON.stringify(picks)])).rows[0].p;
const remove = (tx: Transaction, title: string, who: Who = ME) => tx.query(`select spyglass_remove($1, $2, $3)`, [title, ...who]);

/** Someone's movies in order, having checked positions run 1, 2, 3… */
async function list(tx: Transaction, person = OWNER) {
  const { rows } = await tx.query<{ title_id: string; position: number }>(
    `select title_id, position from rankings where person = $1 and list = 'movie' and position is not null order by position`, [person]);
  assert.deepEqual(rows.map((r) => r.position), rows.map((_, i) => i + 1));
  return rows.map((r) => r.title_id);
}

/** Ranks a title as someone would who likes lower-numbered movies better. */
async function rank(tx: Transaction, title: string) {
  if ((await add(tx, title)) === 1) return;
  const ids = (await list(tx)).filter((id) => id !== title);
  const picks: Pick[] = [];
  for (let step = nextStep(ids, picks); "against" in step; step = nextStep(ids, picks)) {
    picks.push({ against: step.against, result: title < step.against ? "better" : "worse" });
  }
  const end = nextStep(ids, picks);
  assert.equal(await place(tx, title, picks), "index" in end && end.index + 1);
}

test("spyglass: 50 titles added in a jumble end up in order", async () => {
  const db = await spyglass();
  await as(db, OWNER, async (tx) => {
    const jumbled = Array.from({ length: 50 }, (_, i) => movie(((i * 17) % 50) + 1));
    for (const t of jumbled) await rank(tx, t);
    await tx.exec("set constraints all immediate");
    assert.deepEqual(await list(tx), Array.from({ length: 50 }, (_, i) => movie(i + 1)));
    assert.ok((await count(tx, "comparisons")) > 100);
    // Ranked again: moved, not doubled.
    await rank(tx, movie(20));
    assert.equal((await list(tx)).length, 50);
    assert.equal((await list(tx))[19], movie(20));
  });
});

test("spyglass: too close goes directly above; stale or unfinished picks change nothing", async () => {
  const db = await spyglass();
  await as(db, OWNER, async (tx) => {
    for (const n of [1, 2, 3]) await rank(tx, movie(n));
    assert.equal(await add(tx, movie(9)), null, "waits to be ranked");
    for (const picks of [
      [], // backed out
      [{ against: movie(1), result: "better" }], // not the one it would be asked about
      [{ against: movie(2), result: "worse" }], // one pick short
      [{ against: movie(2), result: "too_close" }, { against: movie(1), result: "better" }], // one too many
    ] as Pick[][]) {
      await tx.exec("savepoint s");
      await assert.rejects(place(tx, movie(9), picks), /the list has changed/);
      await tx.exec("rollback to s");
    }
    assert.deepEqual(await list(tx), [1, 2, 3].map(movie));
    assert.equal(await place(tx, movie(9), [{ against: movie(2), result: "too_close" }]), 2);
    assert.deepEqual(await list(tx), [1, 9, 2, 3].map(movie));
  });
});

test("spyglass: shows are their own list, and watching again doesn't rank again", async () => {
  const db = await spyglass();
  await as(db, OWNER, async (tx) => {
    assert.equal(await add(tx, movie(1), ME, "2026-12-01"), 1);
    assert.equal(await add(tx, SHOW), 1);
    assert.equal(await add(tx, movie(1), ME, "2026-12-08"), 1);
    assert.equal(await add(tx, movie(1), ME, "2026-12-08"), 1);
    assert.equal(await count(tx, "watches"), 2, "the same day twice is one watch");
    assert.equal(await count(tx, "rankings"), 2);
  });
});

test("spyglass: removing closes the gap and leaves everyone else's alone", async () => {
  const db = await spyglass();
  await as(db, OWNER, async (tx) => {
    for (const n of [1, 2, 3]) await rank(tx, movie(n));
    await add(tx, movie(2), ME, "2026-12-01");
    await add(tx, movie(2), [null, KID], "2026-12-01");
    await remove(tx, movie(2));
    assert.deepEqual(await list(tx), [1, 3].map(movie));
    assert.deepEqual(await list(tx, KID), [movie(2)]);
    assert.equal(await count(tx, "watches"), 1);
  });
});

test("spyglass: you rank for yourself, Captains for the children, nobody for next door", async () => {
  const db = await spyglass();
  const allowed: [string, Who, string][] = [
    [OWNER, ME, movie(1)],
    [OWNER, [null, KID], movie(1)],
    [TRUSTED, [TRUSTED, null], movie(1)],
    [OTHER_OWNER, [OTHER_OWNER, null], NEIGHBOURS_MOVIE],
  ];
  for (const [who, person, title] of allowed) assert.equal(await as(db, who, (tx) => add(tx, title, person)), 1);
  const refused: [string, Who, string][] = [
    [TRUSTED, ME, movie(1)],
    [TRUSTED, [null, KID], movie(1)],
    [OWNER, [TRUSTED, null], movie(1)],
    [OWNER, [OWNER, KID], movie(1)],
    [OWNER, [null, null], movie(1)],
    [OWNER, [null, NEIGHBOURS_KID], movie(1)],
    [OWNER, ME, NEIGHBOURS_MOVIE],
    [GUEST, [GUEST, null], movie(1)],
    [OUTSIDER, [OUTSIDER, null], movie(1)],
    [OTHER_OWNER, [null, KID], movie(1)],
  ];
  for (const [who, person, title] of refused) await assert.rejects(as(db, who, (tx) => add(tx, title, person)), /not yours to rank/);
  await assert.rejects(as(db, null, (tx) => add(tx, movie(1))), /permission denied/);

  await db.query(`insert into rankings (household_id, profile_id, title_id, list, position) values ($1, $2, $3, 'movie', 1)`, [HOME, OWNER, movie(1)]);
  await assert.rejects(as(db, TRUSTED, (tx) => place(tx, movie(1), [])), /not yours to rank/);
  await assert.rejects(as(db, TRUSTED, (tx) => remove(tx, movie(1))), /not yours to rank/);
});

test("spyglass: the crew see every list, Guests and next door none, and only the functions write", async () => {
  const db = await spyglass(2);
  await db.query(`insert into rankings (household_id, profile_id, title_id, list, position) values ($1, $2, $3, 'movie', 1)`, [HOME, OWNER, movie(1)]);
  for (const [who, sees] of [[OWNER, 1], [TRUSTED, 1], [GUEST, 0], [OUTSIDER, 0], [OTHER_OWNER, 0], [null, 0]] as const) {
    assert.equal(await as(db, who, (tx) => count(tx, "rankings")), sees, `rankings seen by ${who}`);
  }
  assert.equal(await as(db, GUEST, (tx) => count(tx, "titles")), 0);
  assert.equal(await as(db, OWNER, (tx) => tx.query(`update rankings set position = 5`).then((r) => r.affectedRows)), 0);
  await assert.rejects(as(db, OWNER, (tx) => tx.query(`insert into titles (household_id, tmdb_id, media_type, title) values ($1, 7, 'movie', 'X')`, [HOME])), /row-level security/);
});
