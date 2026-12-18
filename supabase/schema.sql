-- Spår – databasschema för Supabase
-- Kör hela filen i Supabase: SQL Editor -> New query -> Run.
-- Lägg sedan in medlemmar längst ner.

-- ---------------------------------------------------------------
-- Tabeller
-- ---------------------------------------------------------------

-- Vilka som får använda appen (allowlist). Alla medlemmar kan chatta med varandra.
create table if not exists public.members (
  email text primary key check (email = lower(email)),
  display_name text not null
);

-- En chatt mellan två personer. member_a < member_b (gemener) så att varje par bara finns en gång.
create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  member_a text not null references public.members (email) on delete cascade,
  member_b text not null references public.members (email) on delete cascade,
  created_at timestamptz not null default now(),
  check (member_a < member_b),
  unique (member_a, member_b)
);

create table if not exists public.tracks (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 80),
  emoji text,
  created_by uuid default auth.uid() references auth.users (id),
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now()
);

create index if not exists tracks_conversation_idx on public.tracks (conversation_id);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  track_id uuid not null references public.tracks (id) on delete cascade,
  author_id uuid not null default auth.uid() references auth.users (id),
  author_email text not null default lower(auth.jwt() ->> 'email'),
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
-- Hjälpfunktioner
-- ---------------------------------------------------------------
create or replace function public.my_email()
returns text
language sql
stable
as $$
  select lower(auth.jwt() ->> 'email');
$$;

create or replace function public.is_member()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.members where email = public.my_email());
$$;

-- Är jag med i den här chatten?
create or replace function public.in_conversation(cid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_member() and exists (
    select 1 from public.conversations c
    where c.id = cid and public.my_email() in (c.member_a, c.member_b)
  );
$$;

-- Får jag se det här spåret?
create or replace function public.can_access_track(tid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.tracks t
    where t.id = tid and public.in_conversation(t.conversation_id)
  );
$$;

-- Öppna (eller skapa) chatten med en annan medlem. Nya chattar får spåret "Allmänt".
create or replace function public.open_conversation(other_email text)
returns public.conversations
language plpgsql
security definer
set search_path = public
as $$
declare
  me text := public.my_email();
  other text := lower(trim(other_email));
  a text;
  b text;
  conv public.conversations;
begin
  if not public.is_member() then
    raise exception 'Inte medlem';
  end if;
  if other = me or not exists (select 1 from public.members where email = other) then
    raise exception 'Okänd mottagare';
  end if;
  a := least(me, other);
  b := greatest(me, other);

  select * into conv from public.conversations where member_a = a and member_b = b;
  if not found then
    insert into public.conversations (member_a, member_b) values (a, b)
    on conflict (member_a, member_b) do nothing
    returning * into conv;
    if conv.id is null then
      select * into conv from public.conversations where member_a = a and member_b = b;
    else
      insert into public.tracks (conversation_id, title, created_by)
      values (conv.id, 'Allmänt', auth.uid());
    end if;
  end if;
  return conv;
end;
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

-- Ett meddelande får bara flyttas till ett spår i samma chatt.
create or replace function public.check_same_conversation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (select conversation_id from public.tracks where id = new.track_id)
     is distinct from (select conversation_id from public.tracks where id = old.track_id) then
    raise exception 'Meddelanden kan bara flyttas inom samma chatt';
  end if;
  return new;
end;
$$;

drop trigger if exists messages_same_conversation on public.messages;
create trigger messages_same_conversation
  before update of track_id on public.messages
  for each row execute function public.check_same_conversation();

-- ---------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------
alter table public.members enable row level security;
alter table public.conversations enable row level security;
alter table public.tracks enable row level security;
alter table public.messages enable row level security;
alter table public.track_reads enable row level security;

drop policy if exists "members read" on public.members;
create policy "members read" on public.members
  for select using (public.is_member());

drop policy if exists "conversations read" on public.conversations;
create policy "conversations read" on public.conversations
  for select using (public.in_conversation(id));

drop policy if exists "tracks read" on public.tracks;
create policy "tracks read" on public.tracks
  for select using (public.in_conversation(conversation_id));
drop policy if exists "tracks insert" on public.tracks;
create policy "tracks insert" on public.tracks
  for insert with check (public.in_conversation(conversation_id) and created_by = auth.uid());
drop policy if exists "tracks update" on public.tracks;
create policy "tracks update" on public.tracks
  for update using (public.in_conversation(conversation_id))
  with check (public.in_conversation(conversation_id));

drop policy if exists "messages read" on public.messages;
create policy "messages read" on public.messages
  for select using (public.can_access_track(track_id));
drop policy if exists "messages insert" on public.messages;
create policy "messages insert" on public.messages
  for insert with check (public.can_access_track(track_id) and author_id = auth.uid());
drop policy if exists "messages update" on public.messages;
create policy "messages update" on public.messages
  for update using (public.can_access_track(track_id))
  with check (public.can_access_track(track_id));
drop policy if exists "messages delete own" on public.messages;
create policy "messages delete own" on public.messages
  for delete using (public.can_access_track(track_id) and author_id = auth.uid());

drop policy if exists "reads own" on public.track_reads;
create policy "reads own" on public.track_reads
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------------------------------------------------------------
-- Rättigheter för inloggade användare (RLS ovan styr vad de faktiskt ser)
-- ---------------------------------------------------------------
grant usage on schema public to authenticated;
grant select on public.members to authenticated;
grant select on public.conversations to authenticated;
grant select, insert, update on public.tracks to authenticated;
grant select, insert, delete on public.messages to authenticated;
grant select, insert, update, delete on public.track_reads to authenticated;
grant execute on function public.my_email() to authenticated;
grant execute on function public.is_member() to authenticated;
grant execute on function public.in_conversation(uuid) to authenticated;
grant execute on function public.can_access_track(uuid) to authenticated;
grant execute on function public.open_conversation(text) to authenticated;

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
-- LÄGG IN MEDLEMMAR HÄR (gemener i mejladressen):
-- ---------------------------------------------------------------
-- insert into public.members (email, display_name) values
--   ('du@example.com', 'Jakob'),
--   ('kompis@example.com', 'Anna');
