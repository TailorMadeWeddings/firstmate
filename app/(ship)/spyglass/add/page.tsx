import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ActionForm } from "@/components/action-form";
import { SearchBox } from "@/components/search-box";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dayKey } from "@/lib/logbook";
import { currentCrew } from "@/lib/players";
import { type Hit, searchTitles, tmdbReady } from "@/lib/tmdb";
import { addTitle } from "../actions";
import { canRank, loadWho } from "../data";
import { Attribution, PeopleSwitcher, Poster } from "../parts";

export const metadata: Metadata = { title: "Add a title · Spyglass · First Mate" };

type Props = { searchParams: Promise<{ who?: string; q?: string }> };

export default function AddPage(props: Props) {
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <Add {...props} />
      </Suspense>
      <Attribution />
    </div>
  );
}

async function Add({ searchParams }: Props) {
  const member = await currentCrew();
  const { who, q = "" } = await searchParams;
  const { people, person } = await loadWho(member, who);
  if (!canRank(member, person.key)) redirect(`/spyglass?who=${person.key}`);
  const query = q.trim().slice(0, 100);
  return (
    <>
      <header className="flex flex-col gap-1">
        <Link href={`/spyglass?who=${person.key}`} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden /> Spyglass
        </Link>
        <h1 className="text-4xl">What has {person.name} watched?</h1>
      </header>
      <PeopleSwitcher
        people={people.filter((p) => canRank(member, p.key))}
        current={person.key}
        href={(key) => `/spyglass/add?${new URLSearchParams({ who: key, ...(query ? { q: query } : {}) })}`}
      />
      {tmdbReady() ? (
        <>
          <div className="flex">
            <SearchBox label="Search movies and shows" placeholder="A movie or show…" />
          </div>
          {query && (
            <Suspense key={query} fallback={<p className="text-muted-foreground">Searching…</p>}>
              <Results who={person.key} query={query} />
            </Suspense>
          )}
        </>
      ) : (
        <p className="rounded-2xl border bg-card p-8 text-center text-muted-foreground">Search isn&apos;t switched on yet: the app needs its TMDB token.</p>
      )}
    </>
  );
}

async function Results({ who, query }: { who: string; query: string }) {
  let hits: Hit[];
  try {
    hits = await searchTitles(query);
  } catch (e) {
    console.error(e);
    return <p role="alert">Couldn&apos;t search just now. Try again in a minute.</p>;
  }
  if (hits.length === 0) return <p className="text-muted-foreground">Nothing found for &ldquo;{query}&rdquo;.</p>;
  const today = dayKey(new Date());
  return (
    <ul className="flex flex-col divide-y rounded-2xl border bg-card">
      {hits.map((h) => (
        <li key={`${h.media_type}${h.tmdb_id}`} className="flex gap-4 p-4">
          <Poster path={h.poster_path} width={92} className="w-16 self-start" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <p>
              <span className="font-semibold">{h.title}</span>{" "}
              <span className="text-sm text-muted-foreground">{[h.media_type === "tv" ? "Show" : "Movie", h.year].filter(Boolean).join(" · ")}</span>
            </p>
            <ActionForm action={addTitle.bind(null, who, h.media_type, h.tmdb_id)} className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Watched on (if you know)
                <Input type="date" name="watched_on" max={today} className="w-40" />
              </label>
              <Button aria-label={`Add ${h.title}${h.year ? ` (${h.year})` : ""}`}>Add</Button>
            </ActionForm>
          </div>
        </li>
      ))}
    </ul>
  );
}
