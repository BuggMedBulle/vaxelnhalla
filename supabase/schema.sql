-- Spår – databasschema för Supabase
-- Kör hela filen i Supabase: SQL Editor -> New query -> Run.
-- Lägg sedan in era två mejladresser längst ner.

-- ---------------------------------------------------------------
-- Tabeller
-- ---------------------------------------------------------------

-- Vilka som får vara med i chatten (allowlist).
create table if not exists public.members (
  email text primary key,
  display_name text not null
);

create table if not exists public.tracks (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 80),
  emoji text,
  created_by uuid not null default auth.uid() references auth.users (id),
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now()
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  track_id uuid not null references public.tracks (id) on delete cascade,
  author_id uuid not null default auth.uid() references auth.users (id),
  author_email text not null default (auth.jwt() ->> 'email'),
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);

create index if not exists messages_track_created_idx
  on public.messages (track_id, created_at);

-- När varje användare senast läste varje spår (för olästa-markeringar).
create table if not exists public.track_reads (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  track_id uuid not null references public.tracks (id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (user_id, track_id)
);

-- ---------------------------------------------------------------
-- Hjälpfunktion: är inloggad användare medlem?
-- ---------------------------------------------------------------
create or replace function public.is_member()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.members
    where lower(email) = lower(auth.jwt() ->> 'email')
  );
$$;

-- Håll tracks.last_message_at uppdaterad (även när ett meddelande flyttas).
create or replace function public.touch_track()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.tracks
     set last_message_at = greatest(last_message_at, new.created_at)
   where id = new.track_id;
  return new;
end;
$$;

drop trigger if exists messages_touch_track on public.messages;
create trigger messages_touch_track
  after insert or update of track_id on public.messages
  for each row execute function public.touch_track();

-- ---------------------------------------------------------------
-- Row Level Security: bara medlemmar ser och skriver något
-- ---------------------------------------------------------------
alter table public.members enable row level security;
alter table public.tracks enable row level security;
alter table public.messages enable row level security;
alter table public.track_reads enable row level security;

drop policy if exists "members read" on public.members;
create policy "members read" on public.members
  for select using (public.is_member());

drop policy if exists "tracks read" on public.tracks;
create policy "tracks read" on public.tracks
  for select using (public.is_member());
drop policy if exists "tracks insert" on public.tracks;
create policy "tracks insert" on public.tracks
  for insert with check (public.is_member() and created_by = auth.uid());
drop policy if exists "tracks update" on public.tracks;
create policy "tracks update" on public.tracks
  for update using (public.is_member()) with check (public.is_member());

drop policy if exists "messages read" on public.messages;
create policy "messages read" on public.messages
  for select using (public.is_member());
drop policy if exists "messages insert" on public.messages;
create policy "messages insert" on public.messages
  for insert with check (public.is_member() and author_id = auth.uid());
-- Båda får flytta meddelanden mellan spår (uppdatera track_id).
drop policy if exists "messages update" on public.messages;
create policy "messages update" on public.messages
  for update using (public.is_member()) with check (public.is_member());
drop policy if exists "messages delete own" on public.messages;
create policy "messages delete own" on public.messages
  for delete using (public.is_member() and author_id = auth.uid());

drop policy if exists "reads own" on public.track_reads;
create policy "reads own" on public.track_reads
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Ge inloggade användare åtkomst via API:t (RLS ovan styr vad de faktiskt ser).
grant usage on schema public to authenticated;
grant select on public.members to authenticated;
grant select, insert, update on public.tracks to authenticated;
grant select, insert, delete on public.messages to authenticated;
grant select, insert, update, delete on public.track_reads to authenticated;
grant execute on function public.is_member() to authenticated;

-- Bara spårets track_id får ändras på ett meddelande, inte texten eller avsändaren.
revoke update on public.messages from authenticated;
grant update (track_id) on public.messages to authenticated;

-- ---------------------------------------------------------------
-- Realtid
-- ---------------------------------------------------------------
alter table public.messages replica identity full;
do $$
begin
  begin
    alter publication supabase_realtime add table public.messages;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.tracks;
  exception when duplicate_object then null;
  end;
end $$;

-- ---------------------------------------------------------------
-- Ett standardspår att börja i
-- ---------------------------------------------------------------
-- (Skapas automatiskt av appen första gången om inget spår finns.)

-- ---------------------------------------------------------------
-- LÄGG IN ER TVÅ HÄR (ändra och kör):
-- ---------------------------------------------------------------
-- insert into public.members (email, display_name) values
--   ('du@example.com', 'Jakob'),
--   ('kompis@example.com', 'Kompis');
