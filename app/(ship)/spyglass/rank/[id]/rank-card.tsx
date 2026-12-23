"use client";

import { Undo2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { ActionForm } from "@/components/action-form";
import { Button } from "@/components/ui/button";
import { type Pick, type Result, nextStep } from "@/lib/spyglass";
import { placeTitle, removeTitle, skipTitle } from "../../actions";
import type { Title } from "../../data";
import { Poster } from "../../parts";

/**
 * Two posters at a time until the new title's place is settled. Nothing is
 * saved before the last pick, so leaving partway changes nothing.
 */
export function RankCard({ who, name, title, list: latest, unranked }: { who: string; name: string; title: Title; list: Title[]; unranked: boolean }) {
  // The list as it was at the first pick: saving refreshes the page underneath.
  const [started, setStarted] = useState<Title[] | null>(null);
  const list = started ?? latest;
  const [picks, setPicks] = useState<Pick[]>([]);
  const [placed, setPlaced] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const ids = list.map((t) => t.id);
  const step = nextStep(ids, picks);

  const startAgain = () => {
    setStarted(null);
    setPicks([]);
    setPlaced(null);
    setProblem(null);
  };
  // Next keeps a page you've left alive, picks and all: leaving starts it over.
  useEffect(() => startAgain, []);

  const save = (all: Pick[]) => {
    setStarted(list);
    startTransition(async () => {
      const result = await placeTitle(who, title.id, all).catch(() => ({ problem: "Couldn't save that. Try again." }));
      if ("position" in result) setPlaced(result.position);
      else setProblem(result.problem);
    });
  };

  const pick = (result: Result) => {
    if (!("against" in step)) return;
    setStarted(list);
    const all = [...picks, { against: step.against, result }];
    setPicks(all);
    if ("index" in nextStep(ids, all)) save(all);
  };
  const back = `/spyglass?who=${who}&list=${title.media_type}`;
  const heading = "text-center font-serif text-2xl font-black tracking-tight md:text-3xl";

  if (placed !== null) {
    return (
      <div className="mx-auto flex max-w-xl flex-col items-center gap-6" role="status">
        <Poster path={title.poster_path} width={342} className="w-40" />
        <h1 className={heading}>
          {title.title} is number {placed} of {list.length + 1} for {name}
        </h1>
        <div className="flex flex-wrap justify-center gap-3">
          <Button asChild size="lg">
            <Link href={back}>See the list</Link>
          </Button>
          <Button asChild size="lg" variant="outline">
            <Link href={`/spyglass/add?who=${who}`}>Add another</Link>
          </Button>
        </div>
      </div>
    );
  }

  const against = "against" in step ? list.find((t) => t.id === step.against)! : null;
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-6">
      <p className="text-center text-sm text-muted-foreground">
        Ranking as <strong className="text-foreground">{name}</strong>
        {"left" in step && ` · ${step.left === 1 ? "last pick" : `up to ${step.left} picks to go`}`}
      </p>
      <h1 className={heading} aria-live="polite">
        {against ? (
          <>
            Is {title.title} better or worse than {against.title}?
          </>
        ) : (
          title.title
        )}
      </h1>
      <div className="mx-auto grid w-full max-w-md grid-cols-2 gap-4">
        {[title, ...(against ? [against] : [])].map((t) => (
          <figure key={t.id} className="flex flex-col gap-2">
            <Poster path={t.poster_path} width={342} className="w-full" />
            <figcaption className="text-center text-sm">
              <span className="font-semibold">{t.title}</span> {t.year && <span className="text-muted-foreground">{t.year}</span>}
            </figcaption>
          </figure>
        ))}
      </div>
      {problem ? (
        <div className="flex flex-col items-center gap-3">
          <p role="alert" className="text-sm text-red-600">
            {problem}
          </p>
          <Button onClick={startAgain}>Start again</Button>
        </div>
      ) : against ? (
        <div className="grid grid-cols-2 gap-3">
          <Button size="lg" onClick={() => pick("better")}>
            Better
          </Button>
          <Button size="lg" onClick={() => pick("worse")}>
            Worse
          </Button>
          <Button size="lg" variant="outline" className="col-span-2" onClick={() => pick("too_close")}>
            Too close to call
          </Button>
        </div>
      ) : list.length === 0 && picks.length === 0 && !pending ? (
        <Button size="lg" onClick={() => save([])}>
          Put it first
        </Button>
      ) : (
        <p className="text-center text-muted-foreground">Saving…</p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" size="sm" disabled={picks.length === 0 || !against} onClick={() => setPicks(picks.slice(0, -1))}>
          <Undo2 aria-hidden /> Undo last pick
        </Button>
        {unranked ? (
          <div className="flex flex-wrap items-center gap-2">
            <ActionForm action={removeTitle.bind(null, who, title.id, title.media_type)} confirm={`${name} hasn't seen ${title.title}? It comes out of their list.`}>
              <Button variant="ghost" size="sm">
                Haven&apos;t seen it
              </Button>
            </ActionForm>
            <ActionForm action={skipTitle.bind(null, who, title.id, title.media_type)}>
              <Button variant="ghost" size="sm" title="Asks again in a week">
                Skip for now
              </Button>
            </ActionForm>
          </div>
        ) : (
          <Button asChild variant="ghost" size="sm">
            <Link href={back}>Not now</Link>
          </Button>
        )}
      </div>
    </div>
  );
}
