// Spyglass's Plex side: who gets credited for a watch, remembered answers for
// shows, and who may decide.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Transaction } from "@electric-sql/pglite";
import { GUEST, HOME, OTHER_HOME, OTHER_OWNER, OWNER, TRUSTED, as, count, setup } from "./db.ts";

const KID = "60000000-0000-0000-0000-000000000001";
const NEIGHBOURS_KID = "60000000-0000-0000-0000-000000000002";
const MOVIE = "80000000-0000-0000-0000-000000000001";
const SHOW = "80000000-0000-0000-0000-000000000002";
const UNMATCHED = "80000000-0000-0000-0000-000000000003";
const SHARED = 1, MINE = 2, FRIEND = 3;

async function plex() {
  const db = await setup();
  await db.exec(`
    insert into dependents (id, household_id, display_name) values ('${KID}', '${HOME}', 'Kid'), ('${NEIGHBOURS_KID}', '${OTHER_HOME}', 'Kid');
    insert into titles (id, household_id, tmdb_id, media_type, title) values
      ('${MOVIE}', '${HOME}', 1, 'movie', 'Movie'), ('${SHOW}', '${HOME}', 1, 'tv', 'Show'), ('${UNMATCHED}', '${HOME}', null, 'movie', 'Moovie');
    insert into plex_names (household_id, media_type, name, title_id) values ('${HOME}', 'movie', 'Moovie', '${UNMATCHED}');
    insert into plex_links (household_id, key_hash, cursor_at) values ('${HOME}', repeat('a', 64), now());
    insert into plex_accounts (household_id, account_id, name, mode, profile_id) values
      ('${HOME}', ${SHARED}, 'TV', 'shared', null), ('${HOME}', ${MINE}, 'Officer', 'personal', '${TRUSTED}'), ('${HOME}', ${FRIEND}, 'Friend', 'ignore', null);
  `);
  return db;
}

let n = 0;
/** A watch arriving from Plex, as the server saves it. */
const arrives = async (tx: Transaction, title: string, account = SHARED) => {
  await tx.exec("reset role");
  await tx.query(`insert into watches (household_id, title_id, watched_on, source_key, account_id, needs_who) values ($1, $2, '2026-12-20', $3, $4, true)`, [HOME, title, `k${++n}`, account]);
  await tx.query(`select spyglass_settle($1)`, [title]);
  await tx.exec("set local role authenticated");
};
const who = (tx: Transaction, title: string, profiles: string[], kids: string[] = []) => tx.query(`select spyglass_who($1, $2, $3)`, [title, profiles, kids]);
const account = (tx: Transaction, id: number, mode: string, profile: string | null = null, kid: string | null = null) =>
  tx.query(`select spyglass_plex_account($1, $2, $3, $4, $5)`, [HOME, id, mode, profile, kid]);
/** Watches credited per person, e.g. { [KID]: 2 }. */
const credited = async (tx: Transaction, title: string) =>
  Object.fromEntries((await tx.query<{ person: string; times: number }>(`select person, times from spyglass_seen where title_id = $1`, [title])).rows.map((r) => [r.person, r.times]));
const waiting = (tx: Transaction) => count(tx, "spyglass_waiting");

test("plex: a shared movie asks each time, and credits everyone ticked", async () => {
  const db = await plex();
  await as(db, OWNER, async (tx) => {
    await arrives(tx, MOVIE);
    assert.equal(await waiting(tx), 1);
    assert.equal(await count(tx, "rankings"), 0);
    await who(tx, MOVIE, [OWNER, TRUSTED], [KID]);
    assert.deepEqual(await credited(tx, MOVIE), { [OWNER]: 1, [TRUSTED]: 1, [KID]: 1 });
    assert.equal(await count(tx, "rankings where position is null"), 3, "each has it to rank");
    await arrives(tx, MOVIE);
    assert.equal(await waiting(tx), 1, "asks again next time");
    await who(tx, MOVIE, []);
    assert.equal(await waiting(tx), 0, "nobody is an answer");
    assert.deepEqual(await credited(tx, MOVIE), { [OWNER]: 1, [TRUSTED]: 1, [KID]: 1 });
  });
});

test("plex: a show asks once, remembers, and can be changed", async () => {
  const db = await plex();
  await as(db, OWNER, async (tx) => {
    await arrives(tx, SHOW);
    await arrives(tx, SHOW);
    assert.equal(await waiting(tx), 1, "one question, not one an episode");
    await who(tx, SHOW, [], [KID]);
    await arrives(tx, SHOW);
    assert.equal(await waiting(tx), 0);
    assert.deepEqual(await credited(tx, SHOW), { [KID]: 3 });
    await who(tx, SHOW, [OWNER], [KID]);
    await arrives(tx, SHOW);
    assert.deepEqual(await credited(tx, SHOW), { [OWNER]: 1, [KID]: 4 });
    // Taken out of someone's list: not credited to them again.
    await tx.query(`select spyglass_remove($1, null, $2)`, [SHOW, KID]);
    await arrives(tx, SHOW);
    assert.deepEqual(await credited(tx, SHOW), { [OWNER]: 2 });
    await who(tx, SHOW, []);
    await arrives(tx, SHOW);
    assert.equal(await waiting(tx), 0, "not us, and don't ask again");
    assert.deepEqual(await credited(tx, SHOW), { [OWNER]: 2 });
  });
});

test("plex: removing a title leaves watches still waiting for an answer", async () => {
  const db = await plex();
  await as(db, OWNER, async (tx) => {
    await tx.query(`select spyglass_add($1, $2, null, '2026-12-01')`, [MOVIE, OWNER]);
    await arrives(tx, MOVIE);
    await tx.query(`select spyglass_remove($1, $2, null)`, [MOVIE, OWNER]);
    assert.equal(await count(tx, "watches"), 1);
    assert.equal(await waiting(tx), 1);
  });
});

test("plex: someone's own account needs no answer, and accounts can change hands", async () => {
  const db = await plex();
  await as(db, OWNER, async (tx) => {
    await arrives(tx, MOVIE, MINE);
    assert.deepEqual(await credited(tx, MOVIE), { [TRUSTED]: 1 });
    assert.equal(await waiting(tx), 0);
    await arrives(tx, SHOW);
    await account(tx, SHARED, "personal", null, KID);
    assert.deepEqual(await credited(tx, SHOW), { [KID]: 1 }, "what was waiting goes to them");
    assert.equal(await count(tx, "plex_links where cursor_at is not null"), 1);
    await account(tx, FRIEND, "shared");
    assert.equal(await count(tx, "plex_links where cursor_at is null"), 1, "a newly followed account is read from the start");
    await arrives(tx, MOVIE, FRIEND);
    assert.equal(await waiting(tx), 1);
    await account(tx, FRIEND, "ignore");
    assert.equal(await waiting(tx), 0);
  });
});

test("plex: an unmatched title waits, then its watches move to the match", async () => {
  const db = await plex();
  await as(db, OWNER, async (tx) => {
    await arrives(tx, UNMATCHED, MINE);
    assert.deepEqual(await credited(tx, UNMATCHED), {});
    await tx.exec("savepoint s");
    await assert.rejects(who(tx, UNMATCHED, [OWNER]), /not yours to say/);
    await tx.exec("rollback to s; reset role");
    await tx.query(`select spyglass_match($1, $2)`, [UNMATCHED, MOVIE]);
    assert.deepEqual(await credited(tx, MOVIE), { [TRUSTED]: 1 });
    assert.equal(await count(tx, `plex_names where title_id = '${MOVIE}'`), 1, "and the name is remembered");
  });
});

test("plex: skipping puts off your own unranked titles, and nobody else's", async () => {
  const db = await plex();
  const skip = (tx: Transaction, profile: string | null, kid: string | null = null) => tx.query(`select spyglass_skip($1, $2, $3)`, [MOVIE, profile, kid]);
  await db.query(`insert into rankings (household_id, profile_id, title_id, list) values ($1, $2, $4, 'movie'), ($1, $3, $4, 'movie')`, [HOME, OWNER, TRUSTED, MOVIE]);
  await as(db, OWNER, async (tx) => {
    await skip(tx, OWNER);
    assert.equal(await count(tx, "rankings where snoozed_until > now() + interval '6 days'"), 1);
  });
  await assert.rejects(as(db, OWNER, (tx) => skip(tx, TRUSTED)), /not yours to rank/);
  await assert.rejects(as(db, TRUSTED, (tx) => skip(tx, null, KID)), /not yours to rank/);
  await db.query(`update rankings set position = 1`);
  await assert.rejects(as(db, OWNER, (tx) => skip(tx, OWNER)), /not yours to rank/, "already ranked");
});

test("plex: only Captains decide, only for our people, and the insides stay shut", async () => {
  const db = await plex();
  await db.query(`insert into watches (household_id, title_id, watched_on, source_key, account_id, needs_who) values ($1, $2, '2026-12-20', 'x', 1, true)`, [HOME, MOVIE]);
  for (const user of [TRUSTED, GUEST, OTHER_OWNER]) {
    await assert.rejects(as(db, user, (tx) => who(tx, MOVIE, [user])), /not yours to say/);
    await assert.rejects(as(db, user, (tx) => account(tx, SHARED, "ignore")), /not yours to change/);
    for (const table of ["plex_links", "plex_accounts"]) assert.equal(await as(db, user, (tx) => count(tx, table)), 0, `${table} seen by ${user}`);
  }
  await assert.rejects(as(db, OWNER, (tx) => who(tx, MOVIE, [GUEST])), /not yours to say/);
  await assert.rejects(as(db, OWNER, (tx) => who(tx, MOVIE, [], [NEIGHBOURS_KID])), /not yours to say/);
  await assert.rejects(as(db, OWNER, (tx) => account(tx, SHARED, "personal", OTHER_OWNER)), /not yours to change/);
  await assert.rejects(as(db, OWNER, (tx) => account(tx, SHARED, "personal")), /plex_accounts_person/);
  assert.equal(await as(db, GUEST, waiting), 0);
  assert.equal(await as(db, OTHER_OWNER, waiting), 0);
  for (const call of [`spyglass_settle('${MOVIE}')`, `spyglass_match('${UNMATCHED}', '${MOVIE}')`, `spyglass_our_people('${HOME}', '{}', '{}')`]) {
    await assert.rejects(as(db, OWNER, (tx) => tx.query(`select ${call}`)), /permission denied/);
  }
});
