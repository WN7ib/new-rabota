begin;

create table if not exists public.app_auto_updates (
  app text primary key check (app in ('latest', 'messenger', 'bank', 'rabota')),
  enabled boolean not null default true
);

insert into public.app_auto_updates (app)
values ('latest'), ('messenger'), ('bank'), ('rabota')
on conflict (app) do nothing;

alter table public.app_auto_updates enable row level security;

revoke all on public.app_auto_updates from public, anon, authenticated;
grant select on public.app_auto_updates to anon, authenticated;
grant update (enabled) on public.app_auto_updates to authenticated;

drop policy if exists app_auto_updates_read on public.app_auto_updates;
create policy app_auto_updates_read on public.app_auto_updates
  for select to anon, authenticated using (true);

drop policy if exists app_auto_updates_admin on public.app_auto_updates;
create policy app_auto_updates_admin on public.app_auto_updates
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

commit;
