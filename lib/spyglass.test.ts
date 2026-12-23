import assert from "node:assert/strict";
import { test } from "node:test";
import { type Pick, nextStep, readPicks, scoreOf } from "./spyglass.ts";
import { toHit } from "./tmdb.ts";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);

/** Picks as someone would who already knows it belongs at index `want`. */
function placeAt(list: string[], want: number) {
  const picks: Pick[] = [];
  for (;;) {
    const step = nextStep(list, picks);
    if ("index" in step) return { index: step.index, picks };
    picks.push({ against: step.against, result: want <= list.indexOf(step.against) ? "better" : "worse" });
  }
}

test("placing: every spot in lists of 0 to 500, in log2(n + 1) picks rounded up", () => {
  for (const n of [0, 1, 2, 3, 10, 100, 500]) {
    for (let want = 0; want <= n; want++) {
      const { index, picks } = placeAt(ids(n), want);
      assert.equal(index, want, `size ${n}`);
      assert.ok(picks.length <= Math.ceil(Math.log2(n + 1)), `size ${n} took ${picks.length}`);
    }
  }
});

test("placing: too close goes directly above, and the picks left never undersell", () => {
  assert.deepEqual(nextStep(ids(5), [{ against: "t2", result: "too_close" }]), { index: 2 });
  assert.deepEqual(nextStep(ids(100), []), { against: "t50", left: 7 });
});

test("scores: hidden under ten titles, then 10.0 down to 0.0", () => {
  assert.equal(scoreOf(1, 9), null);
  assert.equal(scoreOf(1, 10), "10.0");
  assert.equal(scoreOf(10, 10), "0.0");
  assert.equal(scoreOf(2, 10), "8.9");
});

test("picks from the browser are checked", () => {
  const against = "80000000-0000-0000-0000-000000000001";
  assert.deepEqual(readPicks([{ against, result: "better", extra: 1 }]), [{ against, result: "better" }]);
  for (const bad of [null, "x", [null], [{ against, result: "best" }], [{ against: "t1", result: "worse" }], Array(41).fill({ against, result: "worse" })]) {
    assert.equal(readPicks(bad), null);
  }
});

test("TMDB: movies and shows read the same way, with or without a date", () => {
  assert.deepEqual(toHit({ id: 1, title: "Film", release_date: "2014-10-10", poster_path: "/a.jpg" }, "movie"), { tmdb_id: 1, media_type: "movie", title: "Film", year: 2014, poster_path: "/a.jpg" });
  assert.deepEqual(toHit({ id: 2, name: "Show", first_air_date: "" }, "tv"), { tmdb_id: 2, media_type: "tv", title: "Show", year: null, poster_path: null });
});
