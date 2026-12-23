// Is the family's Plex ready for Spyglass? Reads only, changes nothing, and
// sends nothing anywhere but Plex.
//   node scripts/plex-check.mjs [http://<plex mac>:32400]
// Asks for the owner's X-Plex-Token without showing it. Plain Node with no
// packages, so this one file can be copied to the Plex Mac and run there.
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

const PAGE = 200;
const base = (process.argv[2] ?? "http://127.0.0.1:32400").replace(/\/+$/, "");
const token = process.env.PLEX_TOKEN || (await askHidden("Plex token (hidden as you paste): "));
if (!token) stop("No token given.");

function stop(message) {
  console.error(`\n${message}`);
  process.exit(1);
}

function askHidden(question) {
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  // Before the question, so the terminal has stopped echoing by the time anyone types.
  const rl = createInterface({ input: process.stdin, output: silent, terminal: true });
  process.stdout.write(question);
  return new Promise((resolve) => {
    let answer = "";
    rl.on("line", (line) => {
      answer = line.trim();
      rl.close();
    });
    rl.on("close", () => {
      console.log();
      resolve(answer);
    });
  });
}

/** A Plex reply's MediaContainer, or null when it's a 404 (deleted from the library). */
async function plex(path, params = {}, start = 0, size = PAGE) {
  const url = new URL(base + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  let res;
  try {
    res = await fetch(url, {
      // The token goes in a header, never the address, and never to anywhere Plex redirects.
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: {
        Accept: "application/json",
        "X-Plex-Token": token,
        "X-Plex-Container-Start": String(start),
        "X-Plex-Container-Size": String(size),
      },
    });
  } catch (e) {
    stop(`Couldn't reach Plex at ${base} (${e.cause?.code ?? e.message}).\nCheck the address. If Plex's Settings > Network > Secure connections is "Required", plain http is refused.`);
  }
  if (res.status === 401 || res.status === 403) stop(`Plex refused the token (${res.status}). It needs to be the server owner's.`);
  if (res.status === 404) return null;
  if (!res.ok) stop(`Plex answered ${res.status} for ${path}.`);
  try {
    return (await res.json()).MediaContainer ?? {};
  } catch {
    stop(`Plex didn't answer ${path} with JSON.`);
  }
}

const history = (params, start, size) => plex("/status/sessions/history/all", params, start, size);
const date = (seconds) => new Date(seconds * 1000).toLocaleString("en-AU", { timeZone: "Australia/Sydney", dateStyle: "medium", timeStyle: "short" });
const line = (label, value) => console.log(`  ${label.padEnd(44)} ${value}`);
const ratio = (n, of) => `${n} of ${of}`;

// ---- The server and its accounts
const server = await plex("/");
const accounts = new Map(((await plex("/accounts"))?.Account ?? []).map((a) => [Number(a.id), a.name || "(no name)"]));
console.log("\nServer");
line("Plex version", server?.version ?? "unknown");
line("Accounts listed", accounts.size);

// ---- The whole history, oldest first, as the sync will read it
const entries = [];
for (;;) {
  const page = await history({ sort: "viewedAt:asc" }, entries.length);
  const rows = page?.Metadata ?? [];
  entries.push(...rows);
  process.stderr.write(`\rReading history: ${entries.length}`);
  if (rows.length === 0 || entries.length >= (page.totalSize ?? Infinity)) break;
}
process.stderr.write("\n");
if (entries.length === 0) stop("The token works, but Plex returned no history at all.");

const times = entries.map((e) => Number(e.viewedAt)).filter(Number.isFinite);
const oldest = times.reduce((a, b) => Math.min(a, b));
const newest = times.reduce((a, b) => Math.max(a, b));
console.log("\nHistory");
line("Entries", entries.length);
line("Oldest", date(oldest));
line("Newest", date(newest));

console.log("\nWho has history (movies / episodes / other, latest)");
const people = new Map([...accounts.keys()].map((id) => [id, []]));
for (const e of entries) {
  const id = Number(e.accountID);
  if (!people.has(id)) people.set(id, []);
  people.get(id).push(e);
}
for (const [id, list] of people) {
  const n = (type) => list.filter((e) => e.type === type).length;
  const latest = list.reduce((max, e) => Math.max(max, Number(e.viewedAt) || 0), 0);
  line(
    `${accounts.get(id) ?? "(not in the account list)"} [${id}]`,
    list.length ? `${n("movie")} / ${n("episode")} / ${list.length - n("movie") - n("episode")}, ${date(latest)}` : "none",
  );
}

// ---- What the sync relies on
const movies = entries.filter((e) => e.type === "movie");
const episodes = entries.filter((e) => e.type === "episode");
const showKey = (e) => e.grandparentRatingKey ?? e.grandparentKey?.match(/\/library\/metadata\/(\d+)/)?.[1];
const historyKeys = entries.map((e) => e.historyKey).filter(Boolean);
const middle = times.toSorted((a, b) => a - b)[Math.floor(times.length / 2)];
const newer = times.filter((t) => t > middle).length;
const notOlder = times.filter((t) => t >= middle).length;
// Whether the bound itself is included doesn't matter to the sync, so either count passes.
const since = await history({ sort: "viewedAt:asc", "viewedAt>": middle }, 0);
const sinceRows = since?.Metadata ?? [];
const sinceCount = since?.totalSize ?? 0;
const filterWorks = sinceRows.every((e) => Number(e.viewedAt) >= middle) && (since?.totalSize == null || (sinceCount >= newer && sinceCount <= notOlder));

console.log("\nWhat the sync relies on");
line("Entries with their own history ID", ratio(historyKeys.length, entries.length));
line("History IDs are all different", new Set(historyKeys).size === historyKeys.length ? "yes" : "NO");
line("Oldest-first order works", times.every((t, i) => i === 0 || t >= times[i - 1]) ? "yes" : "NO");
line("Asking for entries since a time works", filterWorks ? "yes" : "NO");
line("Movie entries missing a library key", ratio(movies.filter((e) => !e.ratingKey).length, movies.length));
line("Movie entries missing a year or release date", ratio(movies.filter((e) => !e.year && !e.originallyAvailableAt).length, movies.length));
line("Episode entries missing a show key", ratio(episodes.filter((e) => !showKey(e)).length, episodes.length));
line("Episode entries missing season or episode no.", ratio(episodes.filter((e) => e.parentIndex == null || e.index == null).length, episodes.length));

// ---- Can each title be matched to TMDB?
async function matching(label, keys, noKey) {
  const found = { tmdb: 0, other: 0, none: 0, deleted: 0 };
  let done = 0;
  const queue = [...keys];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let key; (key = queue.pop()); ) {
        const item = (await plex(`/library/metadata/${encodeURIComponent(key)}`, { includeGuids: 1 }))?.Metadata?.[0];
        const ids = (item?.Guid ?? []).map((g) => String(g.id));
        if (!item) found.deleted++;
        else if (ids.some((id) => id.startsWith("tmdb://"))) found.tmdb++;
        else if (ids.some((id) => /^(imdb|tvdb):\/\//.test(id))) found.other++;
        else found.none++;
        process.stderr.write(`\rLooking up ${label.toLowerCase()}: ${++done} of ${keys.size} `);
      }
    }),
  );
  if (keys.size) process.stderr.write("\n");
  console.log(`\n${label}`);
  line("Different titles with a library key", keys.size);
  line("Have a TMDB ID", found.tmdb);
  line("Only an IMDb or TVDB ID", found.other);
  line("In the library, but no usable ID", found.none);
  line("Key no longer in the library", found.deleted);
  line("Different titles with no key (match by name)", noKey.size);
}
await matching("Movies", new Set(movies.map((e) => e.ratingKey).filter(Boolean).map(String)), new Set(movies.filter((e) => !e.ratingKey).map((e) => e.title)));
await matching("Shows", new Set(episodes.map(showKey).filter(Boolean).map(String)), new Set(episodes.filter((e) => !showKey(e)).map((e) => e.grandparentTitle)));

console.log("\nDone. Nothing was changed.");
