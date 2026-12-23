-- Migration: spyglass_plex (what the family's Plex server says was watched)
-- A script on the Plex Mac posts new watches to /api/plex every five minutes.
-- Most of the family watches on one shared account, so Plex can't say who it
-- was: Captains answer "Who watched?", once a movie, and once a show, whose
-- answer is remembered for its later episodes.

-- The Plex Mac's key (kept only as its sha256), and how far it has got.
create table public.plex_links (
  household_id    uuid primary key references public.households(id) on delete cascade,
  key_hash        text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  -- The newest watch saved. Null reads Plex's whole history again; repeats are ignored.
  cursor_at       timestamptz,
  last_synced_at  timestamptz,
  problem         text,
  created_at      timestamptz not null default now()
);

-- Plex accounts. New ones are ignored until a Captain says whose they are:
-- the server is shared with people outside the family.
create table public.plex_accounts (
  household_id  uuid not null references public.households(id) on delete cascade,
  account_id    bigint not null,
  name          text not null,
  mode          text not null default 'ignore' check (mode in ('ignore', 'shared', 'personal')),
  profile_id    uuid references public.profiles(id) on delete cascade,
  dependent_id  uuid references public.dependents(id) on delete cascade,
  primary key (household_id, account_id),
  constraint plex_accounts_person check (num_nonnulls(profile_id, dependent_id) = case when mode = 'personal' then 1 else 0 end)
);

-- Titles Plex could only name, and what each turned out to be. Year 0 is unknown.
create table public.plex_names (
  household_id  uuid not null references public.households(id) on delete cascade,
  media_type    text not null,
  name          text not null,
  year          integer not null default 0,
  title_id      uuid not null references public.titles(id) on delete cascade,
  primary key (household_id, media_type, name, year)
);

-- Who watches a show on the shared account. who_known with nobody listed means "not us".
alter table public.titles add column who_known boolean not null default false;
create table public.show_regulars (
  title_id  uuid not null,
  person    uuid not null,
  primary key (title_id, person),
  -- Taking a show out of someone's list also stops crediting them with it.
  foreign key (person, title_id) references public.rankings (person, title_id) on delete cascade
);

alter table public.plex_links     enable row level security;
alter table public.plex_accounts  enable row level security;
alter table public.plex_names     enable row level security;
alter table public.show_regulars  enable row level security;

create policy "Plex link: Owners" on public.plex_links for all to authenticated
  using (public.is_owner_of(household_id)) with check (public.is_owner_of(household_id));
create policy "Plex accounts: Owners" on public.plex_accounts for select to authenticated using (public.is_owner_of(household_id));
create policy "Show regulars: the crew's" on public.show_regulars for select to authenticated
  using (exists (select 1 from public.titles t where t.id = title_id));

-- "Skip for now": not offered to rank again until then.
alter table public.rankings add column snoozed_until timestamptz;

create function public.spyglass_skip(p_title uuid, p_profile uuid, p_dependent uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.rankings set snoozed_until = now() + interval '7 days'
   where title_id = p_title and person = coalesce(p_profile, p_dependent) and position is null
     and public.spyglass_can_rank(household_id, p_profile, p_dependent);
  if not found then
    raise exception 'not yours to rank' using errcode = '42501';
  end if;
end;
$$;

-- What's waiting for an answer, a row per title rather than per episode.
create view public.spyglass_waiting with (security_invoker = true) as
select t.household_id, t.id as title_id, t.media_type, t.title, t.year, t.poster_path, t.tmdb_id is not null as matched,
       count(*)::integer as times, min(w.watched_on) as first_on, max(w.watched_on) as last_on
  from public.watches w join public.titles t on t.id = w.title_id
 where w.needs_who
 group by t.id;

-- How often each person has seen each title, and the latest few days.
create view public.spyglass_seen with (security_invoker = true) as
select w.title_id, p.person, count(*)::integer as times,
       (array_agg(distinct w.watched_on order by w.watched_on desc))[1:10] as days
  from public.watches w join public.watch_people p on p.watch_id = w.id
 group by w.title_id, p.person;

-- ============================================================
-- Credits a title's waiting watches wherever it's already known who was
-- watching: someone's own account, or a show with a remembered answer.
-- Server only.
-- ============================================================
create function public.spyglass_settle(p_title uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.titles;
begin
  select * into t from public.titles where id = p_title for update;
  if t.tmdb_id is null then return; end if;

  insert into public.watch_people (watch_id, household_id, profile_id, dependent_id)
  select w.id, w.household_id, a.profile_id, a.dependent_id
    from public.watches w join public.plex_accounts a using (household_id, account_id)
   where w.title_id = t.id and w.needs_who and a.mode = 'personal'
  on conflict do nothing;

  if t.who_known then
    insert into public.watch_people (watch_id, household_id, profile_id, dependent_id)
    select w.id, w.household_id, k.profile_id, k.dependent_id
      from public.watches w
      join public.plex_accounts a using (household_id, account_id)
      join public.show_regulars r on r.title_id = w.title_id
      join public.rankings k on k.title_id = r.title_id and k.person = r.person
     where w.title_id = t.id and w.needs_who and a.mode = 'shared'
    on conflict do nothing;
  end if;

  update public.watches w set needs_who = false
    from public.plex_accounts a
   where w.title_id = t.id and w.needs_who and a.household_id = w.household_id and a.account_id = w.account_id
     and (a.mode = 'personal' or (a.mode = 'shared' and t.who_known));

  insert into public.rankings (household_id, profile_id, dependent_id, title_id, list)
  select distinct w.household_id, p.profile_id, p.dependent_id, t.id, t.media_type
    from public.watches w join public.watch_people p on p.watch_id = w.id
   where w.title_id = t.id
  on conflict (person, title_id) do nothing;
end;
$$;

-- Whether these are all the household's own: the crew (not Guests) and its children.
create function public.spyglass_our_people(p_household uuid, p_profiles uuid[], p_dependents uuid[])
returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (
    select 1 from unnest(p_profiles) u(id) where not exists (
      select 1 from public.household_members m where m.household_id = p_household and m.profile_id = u.id and m.role <> 'guest')
  ) and not exists (
    select 1 from unnest(p_dependents) u(id) where not exists (
      select 1 from public.dependents d where d.household_id = p_household and d.id = u.id)
  );
$$;

-- ============================================================
-- "Who watched?", answered by a Captain, for every waiting watch of a title.
-- Nobody is an answer too. A show's answer replaces the last one and is
-- remembered; episodes already credited stay as they are.
-- ============================================================
create function public.spyglass_who(p_title uuid, p_profiles uuid[], p_dependents uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.titles;
begin
  select * into t from public.titles where id = p_title for update;
  if t.id is null or t.tmdb_id is null or public.is_owner_of(t.household_id) is not true
     or public.spyglass_our_people(t.household_id, p_profiles, p_dependents) is not true then
    raise exception 'not yours to say' using errcode = '42501';
  end if;

  insert into public.rankings (household_id, profile_id, dependent_id, title_id, list)
  select t.household_id, id, null, t.id, t.media_type from unnest(p_profiles) u(id)
  union
  select t.household_id, null, id, t.id, t.media_type from unnest(p_dependents) u(id)
  on conflict (person, title_id) do nothing;

  if t.media_type = 'tv' then
    delete from public.show_regulars where title_id = t.id;
    insert into public.show_regulars (title_id, person) select distinct t.id, id from unnest(p_profiles || p_dependents) u(id);
    update public.titles set who_known = true where id = t.id;
    perform public.spyglass_settle(t.id);
  else
    insert into public.watch_people (watch_id, household_id, profile_id, dependent_id)
    select w.id, w.household_id, k.profile_id, k.dependent_id
      from public.watches w join public.rankings k on k.title_id = w.title_id and k.person = any (p_profiles || p_dependents)
     where w.title_id = t.id and w.needs_who
    on conflict do nothing;
    update public.watches set needs_who = false where title_id = t.id and needs_who;
  end if;
end;
$$;

-- ============================================================
-- Whose a Plex account is, decided by a Captain. One that was ignored has its
-- history read from the start; ignoring one drops what's still unanswered.
-- ============================================================
create function public.spyglass_plex_account(p_household uuid, p_account bigint, p_mode text, p_profile uuid, p_dependent uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_was text;
  v_title uuid;
begin
  select mode into v_was from public.plex_accounts where household_id = p_household and account_id = p_account for update;
  if v_was is null or public.is_owner_of(p_household) is not true
     or public.spyglass_our_people(p_household, array_remove(array[p_profile], null), array_remove(array[p_dependent], null)) is not true then
    raise exception 'not yours to change' using errcode = '42501';
  end if;
  update public.plex_accounts set mode = p_mode, profile_id = p_profile, dependent_id = p_dependent
   where household_id = p_household and account_id = p_account;
  if p_mode = 'ignore' then
    delete from public.watches where household_id = p_household and account_id = p_account and needs_who;
  else
    if v_was = 'ignore' then
      update public.plex_links set cursor_at = null where household_id = p_household;
    end if;
    for v_title in select distinct title_id from public.watches where household_id = p_household and account_id = p_account and needs_who loop
      perform public.spyglass_settle(v_title);
    end loop;
  end if;
end;
$$;

-- ============================================================
-- An unmatched title turns out to be p_new: its watches move there. Server only.
-- ============================================================
create function public.spyglass_match(p_old uuid, p_new uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.titles o join public.titles n on n.household_id = o.household_id and n.media_type = o.media_type
     where o.id = p_old and o.tmdb_id is null and n.id = p_new and n.tmdb_id is not null
  ) then
    raise exception 'those can''t be matched';
  end if;
  update public.watches set title_id = p_new where title_id = p_old;
  update public.plex_names set title_id = p_new where title_id = p_old;
  delete from public.titles where id = p_old;
  perform public.spyglass_settle(p_new);
end;
$$;

revoke execute on function public.spyglass_settle(uuid) from public, anon, authenticated;
revoke execute on function public.spyglass_match(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.spyglass_our_people(uuid, uuid[], uuid[]) from public, anon, authenticated;
revoke execute on function public.spyglass_who(uuid, uuid[], uuid[]) from public, anon;
revoke execute on function public.spyglass_plex_account(uuid, bigint, text, uuid, uuid) from public, anon;
revoke execute on function public.spyglass_skip(uuid, uuid, uuid) from public, anon;
grant execute on function public.spyglass_skip(uuid, uuid, uuid) to authenticated;
grant execute on function public.spyglass_who(uuid, uuid[], uuid[]) to authenticated;
grant execute on function public.spyglass_plex_account(uuid, bigint, text, uuid, uuid) to authenticated;
