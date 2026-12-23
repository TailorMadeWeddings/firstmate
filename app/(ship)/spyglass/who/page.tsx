import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ActionForm } from "@/components/action-form";
import { Button } from "@/components/ui/button";
import { currentCrew } from "@/lib/players";
import { answerNotUs, answerWho } from "../actions";
import { type Waiting, loadWaiting, loadWho } from "../data";
import { Attribution, PeopleTicks, Poster, onDay } from "../parts";

export const metadata: Metadata = { title: "Who watched? · Spyglass · First Mate" };

export default function WhoPage() {
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <header className="flex flex-col gap-1">
        <Link href="/spyglass" className="flex items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden /> Spyglass
        </Link>
        <h1 className="text-4xl">Who watched?</h1>
        <p className="max-w-prose text-muted-foreground">
          These were on the shared Plex account. Shows are asked about once: later episodes go to the same people, and you can change that on the show&apos;s page.
        </p>
      </header>
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <Questions />
      </Suspense>
      <Attribution />
    </div>
  );
}

const when = (w: Waiting) => {
  const days = w.first_on === w.last_on ? onDay(w.last_on) : `${onDay(w.first_on)} to ${onDay(w.last_on)}`;
  const what = w.media_type === "tv" ? `${w.times} episode${w.times === 1 ? "" : "s"}` : w.times > 1 ? `${w.times} times` : null;
  return [w.media_type === "tv" ? "Show" : "Movie", what, days].filter(Boolean).join(" · ");
};

async function Questions() {
  const member = await currentCrew();
  if (member.role !== "owner") notFound();
  const [{ people }, waiting] = await Promise.all([loadWho(member, undefined), loadWaiting(true)]);
  if (waiting.length === 0) {
    return <p className="rounded-2xl border bg-card p-10 text-center font-serif text-2xl italic text-muted-foreground">All sorted. Nothing to answer.</p>;
  }
  return (
    <>
      <p className="text-sm font-semibold">{waiting.length} to go</p>
      <ul className="flex flex-col gap-3">
        {waiting.map((w) => (
          <li key={w.title_id} className="flex gap-4 rounded-2xl border bg-card p-4">
            <Poster path={w.poster_path} width={92} className="w-16 self-start" />
            <div className="flex min-w-0 flex-1 flex-col gap-3">
              <p>
                <span className="font-semibold">{w.title}</span> {w.year && <span className="text-sm text-muted-foreground">{w.year}</span>}
                <span className="block text-sm text-muted-foreground">{when(w)}</span>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <ActionForm action={answerWho.bind(null, w.title_id)} className="flex flex-wrap items-center gap-2">
                  <PeopleTicks people={people} />
                  <Button size="sm" aria-label={`Save who watched ${w.title}`}>
                    Save
                  </Button>
                </ActionForm>
                <ActionForm action={answerNotUs.bind(null, w.title_id)}>
                  <Button size="sm" variant="ghost" aria-label={`None of us watched ${w.title}`}>
                    Not us
                  </Button>
                </ActionForm>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
