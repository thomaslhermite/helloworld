-- À exécuter une fois dans Supabase : SQL Editor > New query > Run.
create table public.habit_state (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data       jsonb not null,
  version    bigint not null default 1
);

-- Chaque personne ne peut lire et écrire que sa propre ligne.
alter table public.habit_state enable row level security;

create policy "lecture de ses données" on public.habit_state
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "création de ses données" on public.habit_state
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "modification de ses données" on public.habit_state
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

revoke all on public.habit_state from anon, authenticated;
grant select, insert, update on public.habit_state to authenticated;
