-- Migration: spyglass (movies and shows, ranked head to head)
-- Everyone keeps two ordered lists, movies and shows. A new title is placed by
-- a few "better or worse than…?" picks. The crew see everyone's lists; you
-- change your own, and Captains change the children's.
-- Lists are only written by the functions below, so their order can't be
-- scrambled from outside.

-- Whether the caller ranks for this person: themselves, or one of the household's children if they're a Captain.
create function public.spyglass_can_rank(p_household uuid, p_profile uuid, p_dependent uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select case
    when p_dependent is null then p_profile = auth.uid() and public.is_crew_of(p_household)
    else p_profile is null and public.is_owner_of(p_household)
      and exists (select 1 from public.dependents d where d.id = p_dependent and d.household_id = p_household)
  end;
$$;

-- Details from TMDB, kept so pages don't ask for them each time. Its terms allow
-- that for six months, so the morning job (/api/prices) refreshes old ones.
-- Only the app's server (with the secret key) writes them.
create table public.titles (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households(id) on delete cascade,
  -- Null while a title from Plex hasn't been matched to TMDB; it can't be ranked until it is.
  tmdb_id       integer,
  media_type    text not null check (media_type in ('movie', 'tv')),
  title         text not null check (trim(title) <> ''),
  year          integer,
  poster_path   text,
  runtime       integer,
  genres        text[] not null default '{}',
  overview      text,
  updated_at    timestamptz not null default now(),
  unique (household_id, media_type, tmdb_id),
  -- For the foreign keys below: a title in someone's list is their household's, and in the right list.
  unique (id, household_id, media_type)
);

-- One sitting, and everyone who was there.
create table public.watches (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households(id) on delete cascade,
  title_id      uuid not null references public.titles(id) on delete cascade,
  watched_on    date not null,
  -- From Plex: its history entry (so a repeat is ignored), whose account, and which episode.
  source_key    text,
  account_id    bigint,
  season        integer,
  episode       integer,
  -- Nobody has said who was watching yet.
  needs_who     boolean not null default false,
  created_at    timestamptz not null default now(),
  unique (household_id, source_key)
);
create index watches_title on public.watches (title_id);

create table public.watch_people (
  watch_id      uuid not null references public.watches(id) on delete cascade,
  household_id  uuid not null references public.households(id) on delete cascade,
  profile_id    uuid references public.profiles(id) on delete cascade,
  dependent_id  uuid references public.dependents(id) on delete cascade,
  person        uuid not null generated always as (coalesce(profile_id, dependent_id)) stored,
  primary key (watch_id, person),
  constraint watch_people_one_person check ((profile_id is null) <> (dependent_id is null))
);

-- One row per person per title. No position means it's still to be ranked.
create table public.rankings (
  household_id  uuid not null references public.households(id) on delete cascade,
  profile_id    uuid references public.profiles(id) on delete cascade,
  dependent_id  uuid references public.dependents(id) on delete cascade,
  person        uuid not null generated always as (coalesce(profile_id, dependent_id)) stored,
  title_id      uuid not null,
  list          text not null,
  position      integer check (position >= 1),
  added_at      timestamptz not null default now(),
  ranked_at     timestamptz,
  primary key (person, title_id),
  foreign key (title_id, household_id, list) references public.titles (id, household_id, media_type) on delete cascade,
  constraint rankings_one_person check ((profile_id is null) <> (dependent_id is null)),
  -- Checked once renumbering is finished, not halfway through.
  constraint rankings_one_each unique (person, list, position) deferrable initially deferred
);
create index rankings_title on public.rankings (title_id);

-- Every pick made, so a list can be explained, or rebuilt if a bug ever scrambles one.
create table public.comparisons (
  id                bigint generated always as identity primary key,
  household_id      uuid not null references public.households(id) on delete cascade,
  profile_id        uuid references public.profiles(id) on delete cascade,
  dependent_id      uuid references public.dependents(id) on delete cascade,
  title_id          uuid not null references public.titles(id) on delete cascade,
  against_title_id  uuid not null references public.titles(id) on delete cascade,
  result            text not null check (result in ('better', 'worse', 'too_close')),
  created_at        timestamptz not null default now(),
  constraint comparisons_one_person check ((profile_id is null) <> (dependent_id is null))
);

alter table public.titles        enable row level security;
alter table public.watches       enable row level security;
alter table public.watch_people  enable row level security;
alter table public.rankings      enable row level security;
alter table public.comparisons   enable row level security;

create policy "Titles: the crew's" on public.titles for select to authenticated using (public.is_crew_of(household_id));
create policy "Watches: the crew's" on public.watches for select to authenticated using (public.is_crew_of(household_id));
create policy "Watch people: the crew's" on public.watch_people for select to authenticated using (public.is_crew_of(household_id));
create policy "Rankings: the crew's" on public.rankings for select to authenticated using (public.is_crew_of(household_id));
create policy "Comparisons: the crew's" on public.comparisons for select to authenticated using (public.is_crew_of(household_id));

-- ============================================================
-- Someone has seen a title: on a day, if they remember it. It waits to be
-- ranked, unless it's the first in their list, which needs no picks.
-- Returns its position, or null while it waits.
-- ============================================================
create function public.spyglass_add(p_title uuid, p_profile uuid, p_dependent uuid, p_watched_on date)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.titles;
  v_person uuid := coalesce(p_profile, p_dependent);
  v_watch uuid;
  v_position integer;
begin
  select * into t from public.titles where id = p_title;
  if t.id is null or public.spyglass_can_rank(t.household_id, p_profile, p_dependent) is not true then
    raise exception 'not yours to rank' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_person::text || t.media_type, 0));

  if p_watched_on is not null and not exists (
    select 1 from public.watches w join public.watch_people wp on wp.watch_id = w.id
     where w.title_id = t.id and w.watched_on = p_watched_on and wp.person = v_person
  ) then
    insert into public.watches (household_id, title_id, watched_on) values (t.household_id, t.id, p_watched_on) returning id into v_watch;
    insert into public.watch_people (watch_id, household_id, profile_id, dependent_id) values (v_watch, t.household_id, p_profile, p_dependent);
  end if;

  if not exists (select 1 from public.rankings where person = v_person and list = t.media_type and position is not null) then
    v_position := 1;
  end if;
  insert into public.rankings (household_id, profile_id, dependent_id, title_id, list, position, ranked_at)
  values (t.household_id, p_profile, p_dependent, t.id, t.media_type, v_position, case when v_position = 1 then now() end)
  on conflict (person, title_id) do update set position = coalesce(excluded.position, rankings.position), ranked_at = coalesce(rankings.ranked_at, excluded.ranked_at)
  returning position into v_position;
  return v_position;
end;
$$;

-- ============================================================
-- Places a title from its picks: [{"against": <title id>, "result": "better"}, …].
-- Replays the binary search in lib/spyglass.ts over the list as it is now, so
-- picks made against an older list are refused, not misplaced. Placing one
-- that's already ranked moves it. Returns its position.
-- ============================================================
create function public.spyglass_place(p_title uuid, p_profile uuid, p_dependent uuid, p_picks jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.rankings;
  v_person uuid := coalesce(p_profile, p_dependent);
  v_ids uuid[];
  v_pick record;
  lo integer := 0;
  hi integer;
  mid integer;
begin
  select * into r from public.rankings where person = v_person and title_id = p_title;
  if r.title_id is null or public.spyglass_can_rank(r.household_id, p_profile, p_dependent) is not true then
    raise exception 'not yours to rank' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_person::text || r.list, 0));

  v_ids := array(
    select title_id from public.rankings
     where person = v_person and list = r.list and position is not null and title_id <> p_title
     order by position
  );
  hi := cardinality(v_ids);
  for v_pick in
    select (e.value ->> 'against')::uuid as against, e.value ->> 'result' as result
      from jsonb_array_elements(p_picks) with ordinality e order by e.ordinality
  loop
    mid := (lo + hi) / 2;
    if lo >= hi or v_ids[mid + 1] is distinct from v_pick.against then
      raise exception 'the list has changed' using errcode = 'PT409';
    end if;
    case v_pick.result
      when 'better' then hi := mid;
      when 'worse' then lo := mid + 1;
      when 'too_close' then lo := mid; hi := mid; -- directly above the one it's close to
    end case;
  end loop;
  if lo < hi then
    raise exception 'the list has changed' using errcode = 'PT409';
  end if;

  v_ids := v_ids[1:lo] || p_title || v_ids[lo + 1:];
  update public.rankings k
     set position = a.n, ranked_at = case when k.title_id = p_title then now() else k.ranked_at end
    from unnest(v_ids) with ordinality a(id, n)
   where k.person = v_person and k.title_id = a.id and (k.position is distinct from a.n or k.title_id = p_title);
  insert into public.comparisons (household_id, profile_id, dependent_id, title_id, against_title_id, result)
  select r.household_id, p_profile, p_dependent, p_title, (e.value ->> 'against')::uuid, e.value ->> 'result'
    from jsonb_array_elements(p_picks) with ordinality e order by e.ordinality;
  return lo + 1;
end;
$$;

-- ============================================================
-- Added by mistake: takes a title out of someone's list, with their watches
-- of it. Everyone else's stay.
-- ============================================================
create function public.spyglass_remove(p_title uuid, p_profile uuid, p_dependent uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.rankings;
  v_person uuid := coalesce(p_profile, p_dependent);
begin
  select * into r from public.rankings where person = v_person and title_id = p_title;
  if r.title_id is null or public.spyglass_can_rank(r.household_id, p_profile, p_dependent) is not true then
    raise exception 'not yours to rank' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_person::text || r.list, 0));
  delete from public.rankings where person = v_person and title_id = p_title;
  update public.rankings k set position = a.n
    from (select title_id, row_number() over (order by position) as n from public.rankings
           where person = v_person and list = r.list and position is not null) a
   where k.person = v_person and k.title_id = a.title_id and k.position <> a.n;
  delete from public.watch_people wp using public.watches w
   where wp.watch_id = w.id and w.title_id = p_title and wp.person = v_person;
  delete from public.watches w
   where w.title_id = p_title and w.source_key is null and not exists (select 1 from public.watch_people wp where wp.watch_id = w.id);
end;
$$;

revoke execute on function public.spyglass_add(uuid, uuid, uuid, date) from public, anon;
revoke execute on function public.spyglass_place(uuid, uuid, uuid, jsonb) from public, anon;
revoke execute on function public.spyglass_remove(uuid, uuid, uuid) from public, anon;
grant execute on function public.spyglass_add(uuid, uuid, uuid, date) to authenticated;
grant execute on function public.spyglass_place(uuid, uuid, uuid, jsonb) to authenticated;
grant execute on function public.spyglass_remove(uuid, uuid, uuid) to authenticated;
