// Sends what's been watched on Plex to First Mate's Spyglass, every five
// minutes. Runs on the Mac with Plex Media Server, as the same user. It only
// reads from Plex, and only calls out: nothing connects in to the Plex Mac.
//   node plex-sync.mjs setup     asks for the key from Spyglass > Plex, then keeps running
//   node plex-sync.mjs           one sync, now
//   node plex-sync.mjs remove    stops it
// Plain Node with no packages, so this one file is all the Plex Mac needs.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";

const LABEL = "net.kiddfamily.spyglass";
const HOME = join(homedir(), "Library/Application Support/Spyglass");
const CONFIG = join(HOME, "config.json");
const SCRIPT = join(HOME, "plex-sync.mjs");
const PLIST = join(homedir(), "Library/LaunchAgents", `${LABEL}.plist`);
const LOG = join(homedir(), "Library/Logs/spyglass-sync.log");
const PLEX = process.env.PLEX_URL ?? "http://127.0.0.1:32400";
const PAGE = 200;
/** Read again from a little before the last watch, in case Plex recorded one late. First Mate ignores repeats. */
const OVERLAP = 3600;

const log = (message) => console.log(`${new Date().toISOString()} ${message}`);

// ---------- First Mate ----------
async function firstMate(config, body) {
  const res = await fetch(`${config.url}/api/plex`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(130_000),
    headers: { Authorization: `Bearer ${config.key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const reply = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`First Mate answered ${res.status}: ${reply.error ?? "no reason given"}`);
  return reply;
}

// ---------- Plex ----------
/** Plex's own setting on this Mac, read each time, so there's no second copy of it. */
const plexToken = () =>
  process.env.PLEX_TOKEN ?? execFileSync("/usr/bin/defaults", ["read", "com.plexapp.plexmediaserver", "PlexOnlineToken"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

/** A Plex reply's MediaContainer, or null when it's a 404 (deleted from the library). */
async function plex(token, path, params = {}, start = 0) {
  const url = new URL(PLEX + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
    headers: { Accept: "application/json", "X-Plex-Token": token, "X-Plex-Container-Start": String(start), "X-Plex-Container-Size": String(PAGE) },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Plex answered ${res.status} for ${path}`);
  return (await res.json()).MediaContainer ?? {};
}

const yearOf = (item) => Number(item?.year ?? item?.originallyAvailableAt?.slice(0, 4)) || null;

async function sync(config) {
  const token = plexToken();
  const accounts = ((await plex(token, "/accounts"))?.Account ?? []).filter((a) => a.name).map((a) => ({ id: Number(a.id), name: a.name }));
  let { since, follow } = await firstMate(config, { accounts });
  let saved = 0;

  if (follow.length) {
    const from = since ? Math.floor(Date.parse(since) / 1000) - OVERLAP : 0;
    const details = new Map();
    const lookUp = async (key) => {
      if (!details.has(key)) details.set(key, (await plex(token, `/library/metadata/${encodeURIComponent(key)}`, { includeGuids: 1 }))?.Metadata?.[0] ?? null);
      return details.get(key);
    };
    // Oldest first, so if this stops part-way the next run carries on from there.
    for (let start = 0; ; start += PAGE) {
      const page = await plex(token, "/status/sessions/history/all", { sort: "viewedAt:asc", "viewedAt>": from }, start);
      const entries = page?.Metadata ?? [];
      const events = [];
      for (const e of entries) {
        if (!["movie", "episode"].includes(e.type) || !follow.includes(Number(e.accountID)) || !e.historyKey) continue;
        const show = e.type === "episode";
        const key = show ? (e.grandparentRatingKey ?? e.grandparentKey?.match(/\/library\/metadata\/(\d+)/)?.[1]) : e.ratingKey;
        const item = key ? await lookUp(String(key)) : null;
        const name = item?.title ?? (show ? e.grandparentTitle : e.title);
        if (!name) continue;
        const guid = (kind) => (item?.Guid ?? []).map((g) => String(g.id)).find((id) => id.startsWith(`${kind}://`))?.slice(kind.length + 3);
        events.push({
          id: e.historyKey,
          account: Number(e.accountID),
          at: Number(e.viewedAt),
          media_type: show ? "tv" : "movie",
          name,
          // An episode's own date isn't its show's year.
          year: yearOf(item) ?? (show ? null : yearOf(e)),
          tmdb: Number(guid("tmdb")) || null,
          imdb: guid("imdb") ?? null,
          tvdb: guid("tvdb") ?? null,
          season: show ? Number(e.parentIndex ?? NaN) : null,
          episode: show ? Number(e.index ?? NaN) : null,
        });
      }
      if (events.length) {
        const reply = await firstMate(config, { since, events });
        since = reply.since;
        saved += reply.saved;
      }
      if (entries.length < PAGE) break;
    }
  }
  await firstMate(config, { done: true });
  // Quiet when there's nothing new, or the log would grow by 288 lines a day.
  if (saved || process.stdout.isTTY) log(`${saved} new ${saved === 1 ? "watch" : "watches"} sent`);
  return follow.length;
}

async function run(config) {
  try {
    return await sync(config);
  } catch (e) {
    const message = e.cause?.code ? `${e.message} (${e.cause.code})` : e.message;
    log(`Failed: ${message}`);
    // So Spyglass can show it. If First Mate is what's down, the next run says so in the log.
    await firstMate(config, { problem: message.slice(0, 300) }).catch(() => {});
    process.exitCode = 1;
    return null;
  }
}

// ---------- Setting up ----------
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

const launchctl = (...args) => execFileSync("/bin/launchctl", args, { stdio: "ignore" });
const domain = `gui/${process.getuid()}`;
const stop = () => {
  try {
    launchctl("bootout", `${domain}/${LABEL}`);
  } catch {
    // It wasn't running.
  }
};
const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

async function setup(url) {
  try {
    if (!plexToken()) throw new Error();
  } catch {
    console.error("Can't find Plex's settings. Run this on the Mac with Plex Media Server, signed in as the user it runs under.");
    process.exit(1);
  }
  const key = await askHidden("Key from Spyglass > Plex (hidden as you paste): ");
  if (!/^fm_[\w-]{20,100}$/.test(key)) {
    console.error("That doesn't look like a key. It starts with fm_.");
    process.exit(1);
  }
  const config = { url, key };
  const following = await run(config);
  if (following === null) process.exit(1);

  mkdirSync(HOME, { recursive: true });
  writeFileSync(CONFIG, JSON.stringify(config), { mode: 0o600 });
  chmodSync(CONFIG, 0o600);
  const here = fileURLToPath(import.meta.url);
  if (here !== SCRIPT) copyFileSync(here, SCRIPT);
  mkdirSync(join(homedir(), "Library/LaunchAgents"), { recursive: true });
  writeFileSync(
    PLIST,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(SCRIPT)}</string></array>
  <key>StartInterval</key><integer>300</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${xml(LOG)}</string>
  <key>StandardErrorPath</key><string>${xml(LOG)}</string>
</dict></plist>
`,
  );
  stop();
  // launchd can take a moment to let go of the old one.
  for (let tries = 1; ; tries++) {
    try {
      launchctl("bootstrap", domain, PLIST);
      break;
    } catch (e) {
      if (tries === 5) throw e;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  console.log(`Running every five minutes. Its log is ${LOG}`);
  if (!following) console.log("Now go to Spyglass > Plex and say whose each account is. Nothing is sent until you do.");
}

const [command, address] = process.argv.slice(2);
if (command === "setup") {
  await setup((address ?? "https://www.kiddfamily.net").replace(/\/+$/, ""));
} else if (command === "remove") {
  stop();
  for (const file of [PLIST, CONFIG, SCRIPT]) if (existsSync(file)) unlinkSync(file);
  console.log("Stopped and removed. What it already sent stays in Spyglass.");
} else if (command) {
  console.error("Use setup, remove, or nothing to sync now.");
  process.exitCode = 1;
} else if (process.env.SPYGLASS_KEY) {
  await run({ url: process.env.SPYGLASS_URL, key: process.env.SPYGLASS_KEY });
} else if (existsSync(CONFIG)) {
  await run(JSON.parse(readFileSync(CONFIG, "utf8")));
} else {
  console.error("Not set up yet: run it with setup first.");
  process.exitCode = 1;
}
