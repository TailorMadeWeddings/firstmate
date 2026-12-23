import type { Metadata } from "next";
import { ArrowRight, Plus } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { Button } from "@/components/ui/button";
import { canSeeConstitution, currentCrew } from "@/lib/players";
import { LISTS, type MediaType, SCORES_FROM, isMediaType, scoreOf } from "@/lib/spyglass";
import { type Title, canRank, loadList, loadWaiting, loadWho } from "./data";
import { Attribution, PeopleSwitcher, Poster } from "./parts";

export const metadata: Metadata = { title: "Spyglass · First Mate" };

type Props = { searchParams: Promise<{ who?: string; list?: string }> };

export default function SpyglassPage(props: Props) {
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <header className="flex flex-col gap-1">
        <p className="text-[11px] font-semibold uppercase tracking-[0.3em] text-muted-foreground">Spyglass</p>
        <h1 className="text-4xl">What we&apos;ve watched, best first</h1>
      </header>
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <Rankings {...props} />
      </Suspense>
      <Suspense>
        <PlexLinkForCaptains />
      </Suspense>
      <Attribution />
    </div>
  );
}

async function PlexLinkForCaptains() {
  const member = await currentCrew();
  if (member.role !== "owner" || !(await canSeeConstitution(member))) return null;
  return (
    <Link href="/spyglass/plex" className="self-start text-sm text-muted-foreground hover:underline">
      Plex settings
    </Link>
  );
}

async function Rankings({ searchParams }: Props) {
  const member = await currentCrew();
  const search = await searchParams;
  const list: MediaType = isMediaType(search.list) ? search.list : "movie";
  const { people, person } = await loadWho(member, search.who);
  const [{ ranked, waiting, skipped }, unanswered] = await Promise.all([loadList(person.id, list), member.role === "owner" ? loadWaiting(true) : []]);
  const mine = canRank(member, person.key);
  const tab = "rounded-md px-4 py-1.5 text-sm text-muted-foreground hover:text-foreground aria-[current=page]:bg-primary aria-[current=page]:text-primary-foreground";
  const noun = LISTS[list].toLowerCase();

  return (
    <>
      {unanswered.length > 0 && (
        <Link href="/spyglass/who" className="flex items-center gap-3 rounded-2xl border border-primary bg-card p-4 font-semibold hover:bg-muted">
          <span className="flex-1">
            Who watched {unanswered.length === 1 ? unanswered[0].title : `these ${unanswered.length} titles`}?
          </span>
          <ArrowRight className="size-5" aria-hidden />
        </Link>
      )}
      <PeopleSwitcher people={people} current={person.key} href={(key) => `/spyglass?who=${key}&list=${list}`} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Movies or shows" className="flex rounded-lg border bg-card p-0.5">
          {(Object.keys(LISTS) as MediaType[]).map((l) => (
            <Link key={l} href={`/spyglass?who=${person.key}&list=${l}`} aria-current={l === list ? "page" : undefined} className={tab}>
              {LISTS[l]}
            </Link>
          ))}
        </nav>
        {mine && (
          <Button asChild>
            <Link href={`/spyglass/add?who=${person.key}`}>
              <Plus aria-hidden /> Add for {person.name}
            </Link>
          </Button>
        )}
      </div>

      {waiting.length > 0 && (
        <section aria-labelledby="to-rank" className="flex flex-col gap-3 rounded-2xl border bg-card p-4">
          <h2 id="to-rank" className="font-serif text-xl font-black">
            To rank <span className="text-muted-foreground">({waiting.length})</span>
          </h2>
          <ToRank titles={waiting} who={person.key} mine={mine} />
        </section>
      )}

      {skipped.length > 0 && (
        <details className="rounded-2xl border bg-card p-4">
          <summary className="cursor-pointer text-sm font-medium">Skipped for now ({skipped.length})</summary>
          <div className="pt-3">
            <ToRank titles={skipped} who={person.key} mine={mine} />
          </div>
        </details>
      )}

      {ranked.length === 0 ? (
        <p className="rounded-2xl border bg-card p-10 text-center font-serif text-2xl italic text-muted-foreground">
          {person.name} hasn&apos;t ranked any {noun} yet.
        </p>
      ) : (
        <>
          <ol className="flex flex-col divide-y rounded-2xl border bg-card">
            {ranked.map((t) => (
              <li key={t.id}>
                <Link href={`/spyglass/title/${t.id}?who=${person.key}`} className="flex items-center gap-4 px-4 py-3 hover:bg-muted">
                  <span className="w-8 shrink-0 text-right font-serif text-2xl font-black tabular-nums">{t.position}</span>
                  <Poster path={t.poster_path} width={92} className="w-12" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{t.title}</span>
                    {t.year && <span className="block text-sm text-muted-foreground">{t.year}</span>}
                  </span>
                  {ranked.length >= SCORES_FROM && <span className="font-semibold tabular-nums">{scoreOf(t.position, ranked.length)}</span>}
                </Link>
              </li>
            ))}
          </ol>
          {ranked.length < SCORES_FROM && (
            <p className="text-sm text-muted-foreground">
              Scores out of 10 appear once there are {SCORES_FROM} {noun} here.
            </p>
          )}
        </>
      )}
    </>
  );
}

function ToRank({ titles, who, mine }: { titles: Title[]; who: string; mine: boolean }) {
  return (
    <ul className="flex flex-col gap-2">
      {titles.map((t) => (
        <li key={t.id} className="flex items-center gap-3">
          <Poster path={t.poster_path} width={92} className="w-10" />
          <Link href={`/spyglass/title/${t.id}?who=${who}`} className="min-w-0 flex-1 hover:underline">
            <span className="font-semibold">{t.title}</span> {t.year && <span className="text-sm text-muted-foreground">{t.year}</span>}
          </Link>
          {mine && (
            <Button asChild size="sm" variant="secondary">
              <Link href={`/spyglass/rank/${t.id}?who=${who}`} aria-label={`Rank ${t.title}`}>
                Rank it
              </Link>
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
