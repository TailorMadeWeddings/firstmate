import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { currentCrew } from "@/lib/players";
import { isId } from "@/lib/spyglass";
import { canRank, loadList, loadTitle, loadWho } from "../../data";
import { RankCard } from "./rank-card";

export const metadata: Metadata = { title: "Rank · Spyglass · First Mate" };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ who?: string }> };

export default function RankPage(props: Props) {
  return (
    <Suspense fallback={<p className="text-muted-foreground">Loading…</p>}>
      <Rank {...props} />
    </Suspense>
  );
}

async function Rank({ params, searchParams }: Props) {
  const member = await currentCrew();
  const [{ id }, { who }] = await Promise.all([params, searchParams]);
  const title = isId(id) ? await loadTitle(id) : null;
  if (!title) notFound();
  const { person } = await loadWho(member, who);
  const { ranked, waiting, skipped } = await loadList(person.id, title.media_type);
  const unranked = [...waiting, ...skipped].some((t) => t.id === id);
  // Only something already in their list can be placed.
  if (!canRank(member, person.key) || !(unranked || ranked.some((t) => t.id === id))) redirect(`/spyglass/title/${id}?who=${person.key}`);
  return <RankCard key={`${person.key}${id}`} who={person.key} name={person.name} title={title} list={ranked.filter((t) => t.id !== id)} unranked={unranked} />;
}
