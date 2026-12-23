import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { ActionForm } from "@/components/action-form";
import { SearchBox } from "@/components/search-box";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { type Hit, searchTitles, tmdbReady } from "@/lib/tmdb";
import { matchTitle, setAccount } from "../actions";
import { type PlexAccount, type Waiting, currentPlexOwner, loadPlex, loadWaiting, loadWho } from "../data";
import { Attribution, Poster, onDay } from "../parts";
import { PlexKey } from "./plex-key";

export const metadata: Metadata = { title: "Plex · Spyglass · First Mate" };

type Props = { searchParams: Promise<{ match?: string; q?: string }> };

const at = (iso: string) =>
  new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

export default function PlexPage(props: Props) {
  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <Plex {...props} />
      </Suspense>
      <Attribution />
    </div>
  );
}

const choiceOf = (a: PlexAccount) => (a.profile_id ? `p:${a.profile_id}` : a.dependent_id ? `d:${a.dependent_id}` : a.mode);

async function Plex({ searchParams }: Props) {
  const member = await currentPlexOwner();
  const [{ match, q }, { link, accounts }, { people }, unmatched] = await Promise.all([searchParams, loadPlex(), loadWho(member, undefined), loadWaiting(false)]);
  const matching = unmatched.find((u) => u.title_id === match);
  const heading = "font-serif text-2xl font-black";

  return (
    <>
      <header className="flex flex-col gap-1">
        <Link href="/spyglass" className="flex items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden /> Spyglass
        </Link>
        <h1 className="text-4xl">Plex</h1>
        <p className="max-w-prose text-muted-foreground">What&apos;s watched on Plex shows up here within about five minutes.</p>
      </header>

      <section aria-labelledby="sync" className="flex flex-col gap-3 rounded-2xl border bg-card p-4">
        <h2 id="sync" className={heading}>
          The Plex Mac
        </h2>
        {link?.problem && (
          <p role="alert" className="text-sm text-red-600">
            The last sync failed: {link.problem}
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          {!link ? "Not connected yet. Make a key, then run setup on the Plex Mac with it." : link.last_synced_at ? `Last synced ${at(link.last_synced_at)}.` : "Waiting for the Plex Mac's first sync."}
        </p>
        <PlexKey linked={!!link} />
      </section>

      {accounts.length > 0 && (
        <section aria-labelledby="accounts" className="flex flex-col gap-3">
          <h2 id="accounts" className={heading}>
            Whose account is it?
          </h2>
          <p className="max-w-prose text-sm text-muted-foreground">
            Nothing is read from an ignored account. When you stop ignoring one, its whole Plex history comes in with the next sync.
          </p>
          <ul className="flex flex-col divide-y rounded-2xl border bg-card">
            {accounts.map((a) => (
              <li key={a.account_id} className="p-4">
                <ActionForm key={choiceOf(a)} action={setAccount.bind(null, a.account_id)} reset={false} className="flex flex-wrap items-center gap-3">
                  <label className="flex min-w-60 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="min-w-32 flex-1 font-semibold">{a.name}</span>
                    <NativeSelect name="choice" defaultValue={choiceOf(a)} className="w-56">
                      <option value="ignore">Ignore it</option>
                      <option value="shared">Shared: ask who watched</option>
                      {people.map((p) => (
                        <option key={p.key} value={p.key}>
                          Only {p.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </label>
                  <Button size="sm" variant="secondary" aria-label={`Save ${a.name}`}>
                    Save
                  </Button>
                </ActionForm>
              </li>
            ))}
          </ul>
        </section>
      )}

      {unmatched.length > 0 && (
        <section aria-labelledby="unmatched" className="flex flex-col gap-3">
          <h2 id="unmatched" className={heading}>
            What are these?
          </h2>
          <p className="max-w-prose text-sm text-muted-foreground">Plex only had a name for these, and it wasn&apos;t enough to be sure. Home videos can stay here.</p>
          <ul className="flex flex-col divide-y rounded-2xl border bg-card">
            {unmatched.map((u) => (
              <li key={u.title_id} className="flex flex-wrap items-center gap-3 p-4">
                <span className="min-w-0 flex-1">
                  <span className="font-semibold">{u.title}</span> {u.year && <span className="text-sm text-muted-foreground">{u.year}</span>}
                  <span className="block text-sm text-muted-foreground">
                    {u.media_type === "tv" ? "Show" : "Movie"} · last watched {onDay(u.last_on)}
                  </span>
                </span>
                {u !== matching && (
                  <Button asChild size="sm" variant="secondary">
                    <Link href={`/spyglass/plex?${new URLSearchParams({ match: u.title_id, q: u.title })}`} scroll={false} aria-label={`Find ${u.title}`}>
                      Find it
                    </Link>
                  </Button>
                )}
                {u === matching && (
                  <div key={u.title_id} className="flex basis-full flex-col gap-3">
                    <SearchBox label={`Search for ${u.title}`} placeholder="Its real name…" />
                    {q?.trim() && (
                      <Suspense key={q} fallback={<p className="text-muted-foreground">Searching…</p>}>
                        <Matches title={u} query={q.trim().slice(0, 100)} />
                      </Suspense>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

async function Matches({ title, query }: { title: Waiting; query: string }) {
  let hits: Hit[];
  try {
    if (!tmdbReady()) return <p>Search isn&apos;t switched on yet: the app needs its TMDB token.</p>;
    hits = (await searchTitles(query)).filter((h) => h.media_type === title.media_type);
  } catch (e) {
    console.error(e);
    return <p role="alert">Couldn&apos;t search just now. Try again in a minute.</p>;
  }
  if (hits.length === 0) return <p className="text-muted-foreground">Nothing found for &ldquo;{query}&rdquo;.</p>;
  return (
    <ul className="flex flex-col gap-2">
      {hits.map((h) => (
        <li key={h.tmdb_id} className="flex items-center gap-3">
          <Poster path={h.poster_path} width={92} className="w-10" />
          <span className="min-w-0 flex-1">
            {h.title} {h.year && <span className="text-sm text-muted-foreground">{h.year}</span>}
          </span>
          <ActionForm action={matchTitle.bind(null, title.title_id, h.tmdb_id)}>
            <Button size="sm" aria-label={`It's ${h.title}${h.year ? ` (${h.year})` : ""}`}>
              That&apos;s it
            </Button>
          </ActionForm>
        </li>
      ))}
    </ul>
  );
}
