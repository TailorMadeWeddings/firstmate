import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ActionForm } from "@/components/action-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { dayKey } from "@/lib/logbook";
import { currentCrew } from "@/lib/players";
import { isId, scoreOf } from "@/lib/spyglass";
import { addWatch, changeRegulars, removeTitle } from "../../actions";
import { canRank, loadRegulars, loadSeenBy, loadTitle, loadWho } from "../../data";
import { Attribution, PeopleTicks, Poster, onDay } from "../../parts";

export const metadata: Metadata = { title: "Title · Spyglass · First Mate" };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ who?: string }> };

const length = (minutes: number) => [minutes >= 60 && `${Math.floor(minutes / 60)}h`, minutes % 60 > 0 && `${minutes % 60}m`].filter(Boolean).join(" ");

export default function TitlePage(props: Props) {
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
        <TitleDetails {...props} />
      </Suspense>
      <Attribution />
    </div>
  );
}

async function TitleDetails({ params, searchParams }: Props) {
  const member = await currentCrew();
  const [{ id }, { who }] = await Promise.all([params, searchParams]);
  const title = isId(id) ? await loadTitle(id) : null;
  if (!title) notFound();
  const [{ people, person }, seenBy, regulars] = await Promise.all([
    loadWho(member, who),
    loadSeenBy(title),
    member.role === "owner" && title.media_type === "tv" ? loadRegulars(title.id) : null,
  ]);
  const watchers = people.filter((p) => seenBy.has(p.id));
  const facts = [title.media_type === "tv" ? "Show" : "Movie", title.year, title.runtime && length(title.runtime), title.genres.join(", ")].filter(Boolean);

  return (
    <>
      <Link href={`/spyglass?who=${person.key}&list=${title.media_type}`} className="flex items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> {person.name}&apos;s list
      </Link>
      <div className="flex flex-col gap-6 sm:flex-row">
        <Poster path={title.poster_path} width={342} className="w-40 self-start sm:w-52" />
        <div className="flex flex-col gap-3">
          <h1 className="text-4xl">{title.title}</h1>
          <p className="text-sm text-muted-foreground">{facts.join(" · ")}</p>
          {title.overview && <p className="max-w-prose">{title.overview}</p>}
        </div>
      </div>

      <section aria-labelledby="seen-by" className="flex flex-col gap-3">
        <h2 id="seen-by" className="font-serif text-2xl font-black">
          Who&apos;s seen it
        </h2>
        {watchers.length === 0 && <p className="text-muted-foreground">Nobody yet.</p>}
        <ul className="flex flex-col divide-y rounded-2xl border bg-card empty:hidden">
          {watchers.map((p) => {
            const { position, size, times, days } = seenBy.get(p.id)!;
            const score = position && scoreOf(position, size);
            return (
              <li key={p.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4">
                <span className="size-3 rounded-full" style={{ background: p.color }} aria-hidden />
                <span className="min-w-40 flex-1">
                  <span className="font-semibold">{p.name}</span>{" "}
                  <span className="text-sm">{position ? `number ${position} of ${size}${score ? ` · ${score}` : ""}` : "not ranked yet"}</span>
                  {times > 0 && (
                    <span className="block text-sm text-muted-foreground">
                      {title.media_type === "tv" && times > 1 ? `Watched ${times} times, last on ${onDay(days[0])}` : `Watched ${days.map(onDay).join(", ")}`}
                      {title.media_type === "movie" && times > days.length && ` and ${times - days.length} more`}
                    </span>
                  )}
                </span>
                {canRank(member, p.key) && (
                  <span className="flex gap-2">
                    {(!position || size > 1) && (
                      <Button asChild size="sm" variant="secondary">
                        <Link href={`/spyglass/rank/${title.id}?who=${p.key}`} aria-label={`${position ? "Re-rank" : "Rank"} for ${p.name}`}>
                          {position ? "Re-rank" : "Rank it"}
                        </Link>
                      </Button>
                    )}
                    <ActionForm action={removeTitle.bind(null, p.key, title.id, title.media_type)} confirm={`Take ${title.title} out of ${p.name}'s list, with the days they watched it?`}>
                      <Button size="sm" variant="ghost" className="text-red-600" aria-label={`Remove from ${p.name}'s list`}>
                        Remove
                      </Button>
                    </ActionForm>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {regulars && (
        <ActionForm key={regulars.join()} action={changeRegulars.bind(null, title.id)} reset={false} className="flex flex-wrap items-center gap-2 rounded-2xl border bg-card p-4">
          <p className="basis-full text-sm">
            New episodes on the shared Plex account go to
            <span className="block text-muted-foreground">Changing this doesn&apos;t change who&apos;s already been credited.</span>
          </p>
          <PeopleTicks people={people} ticked={regulars} />
          <Button variant="secondary">Save</Button>
        </ActionForm>
      )}

      <ActionForm action={addWatch.bind(null, title.id)} className="flex flex-wrap items-end gap-2 rounded-2xl border bg-card p-4">
        <label className="flex min-w-32 flex-1 flex-col gap-1 text-sm">
          Who else saw it, or saw it again?
          <NativeSelect name="who" defaultValue={person.key}>
            {people
              .filter((p) => canRank(member, p.key))
              .map((p) => (
                <option key={p.key} value={p.key}>
                  {p.name}
                </option>
              ))}
          </NativeSelect>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Watched on (if you know)
          <Input type="date" name="watched_on" max={dayKey(new Date())} className="w-40" />
        </label>
        <Button>Add</Button>
      </ActionForm>
    </>
  );
}
