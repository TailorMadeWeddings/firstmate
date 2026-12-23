import assert from "node:assert/strict";
import { test } from "node:test";
import { readBatch } from "./plex.ts";
import { type Hit, exactMatch } from "./tmdb.ts";

const event = { id: "/status/sessions/history/1", account: 1, at: 1_766_000_000, media_type: "movie", name: "Film", year: 2014, tmdb: 5, imdb: "tt0123456", tvdb: null, season: null, episode: null };
const now = 1_767_000_000_000;

test("a batch from the Plex Mac is read, and odd extras are dropped", () => {
  const read = readBatch({ since: "2026-12-01T00:00:00+00:00", accounts: [{ id: 1, name: " TV " }], events: [{ ...event, year: 14, tmdb: "5", imdb: "x", tvdb: "77; drop", junk: 1 }] }, now);
  assert.ok(typeof read !== "string");
  assert.deepEqual(read.accounts, [{ id: 1, name: "TV" }]);
  assert.deepEqual(read.events, [{ ...event, year: null, tmdb: null, imdb: null }]);
  assert.deepEqual([read.since, read.done, read.problem], ["2026-12-01T00:00:00+00:00", false, null]);
});

test("a broken batch says what's wrong", () => {
  for (const bad of [null, "x", { events: {} }, { events: [null] }, { accounts: [{ id: 1 }] }, { events: Array(201).fill(event) }]) assert.equal(typeof readBatch(bad, now), "string");
  for (const change of [{ id: "" }, { account: "1" }, { at: 5 }, { at: now }, { name: " " }, { media_type: "track" }]) {
    assert.equal(typeof readBatch({ events: [{ ...event, ...change }] }, now), "string", JSON.stringify(change));
  }
});

test("matching by name takes only an exact, single answer", () => {
  const hit = (tmdb_id: number, title: string, year: number, media_type: Hit["media_type"] = "movie"): Hit => ({ tmdb_id, title, year, media_type, poster_path: null });
  const hits = [hit(1, "Film", 2014), hit(2, "Film", 1999), hit(3, "Film Two", 2014), hit(4, "Film", 2014, "tv")];
  assert.equal(exactMatch(hits, "movie", "film ", 2014), 1);
  assert.equal(exactMatch(hits, "movie", "Film", null), null, "two could be it");
  assert.equal(exactMatch(hits, "tv", "Film", null), 4);
  assert.equal(exactMatch(hits, "movie", "Film", 2015), null);
});
