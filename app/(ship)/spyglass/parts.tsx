// Pieces Spyglass's pages share.
import { Clapperboard } from "lucide-react";
import Link from "next/link";
import { poster } from "@/lib/spyglass";
import type { CrewMember } from "../logbook/data";

/** A date as "20 Dec 2026". */
export const onDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** A poster, or a plain card when TMDB has none. The title is always written beside it, so it's decorative. */
export function Poster({ path, width, className = "" }: { path: string | null; width: 92 | 185 | 342; className?: string }) {
  const src = poster(path, width);
  const shape = `aspect-[2/3] shrink-0 rounded-lg border bg-muted object-cover ${className}`;
  return src ? (
    // TMDB already serves these small and fast.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" loading="lazy" className={shape} />
  ) : (
    <span className={`flex items-center justify-center text-muted-foreground ${shape}`} aria-hidden>
      <Clapperboard className="size-1/3" />
    </span>
  );
}

/** Whose list: everyone in the crew, as a row of links. */
export function PeopleSwitcher({ people, current, href }: { people: CrewMember[]; current: string; href: (key: string) => string }) {
  return (
    <nav aria-label="Whose list" className="flex flex-wrap gap-2">
      {people.map((p) => (
        <Link
          key={p.key}
          href={href(p.key)}
          aria-current={p.key === current ? "page" : undefined}
          className="flex items-center gap-2 rounded-full border bg-card px-4 py-2 text-sm font-semibold text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-foreground"
        >
          <span className="size-3 rounded-full" style={{ background: p.color }} aria-hidden />
          {p.name}
        </Link>
      ))}
    </nav>
  );
}

/** Tick boxes for the crew, named "who". */
export function PeopleTicks({ people, ticked = [] }: { people: CrewMember[]; ticked?: string[] }) {
  return people.map((p) => (
    <label
      key={p.key}
      className="flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-medium has-[:checked]:border-primary has-[:checked]:bg-primary/10 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
    >
      <input type="checkbox" name="who" value={p.key} defaultChecked={ticked.includes(p.id)} className="size-4 accent-primary" />
      {p.name}
    </label>
  ));
}

/** TMDB's terms ask for its logo and this sentence. */
export function Attribution() {
  return (
    <footer className="flex items-center gap-3 border-t pt-4 text-xs text-muted-foreground">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="https://www.themoviedb.org/assets/v4/logos/v2/blue_short-8e7b30f73a4020692ccca9c88bafe5dcb6f8a62a4c6bc55cd9ba82bb2cd95f6c.svg" alt="TMDB" className="h-3 w-auto" />
      This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.
    </footer>
  );
}
