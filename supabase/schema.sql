-- Wolfpack: run in Supabase > SQL Editor > New query. Safe to run again after updates.

create table if not exists public.watchlist (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  symbol      text not null check (char_length(symbol) between 1 and 20),
  name        text,
  position    integer not null default 0,
  created_at  timestamptz not null default now(),
  unique (user_id, symbol)
);

-- v1.1: portfolio + ETF support (safe to re-run)
alter table public.watchlist add column if not exists type     text;
alter table public.watchlist add column if not exists shares   numeric check (shares is null or shares >= 0);
alter table public.watchlist add column if not exists avg_cost numeric check (avg_cost is null or avg_cost >= 0);

create index if not exists watchlist_user_position on public.watchlist (user_id, position);

-- Row Level Security: every user sees and edits only their own rows.
alter table public.watchlist enable row level security;

drop policy if exists "read own"   on public.watchlist;
drop policy if exists "insert own" on public.watchlist;
drop policy if exists "update own" on public.watchlist;
drop policy if exists "delete own" on public.watchlist;

create policy "read own"   on public.watchlist for select to authenticated using ((select auth.uid()) = user_id);
create policy "insert own" on public.watchlist for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "update own" on public.watchlist for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "delete own" on public.watchlist for delete to authenticated using ((select auth.uid()) = user_id);

-- Live updates: a change on one device shows up on the others within a second.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'watchlist'
  ) then
    alter publication supabase_realtime add table public.watchlist;
  end if;
end $$;
