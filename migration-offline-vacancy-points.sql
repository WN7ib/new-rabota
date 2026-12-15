-- New.работа: public workplace location and explicitly published employer contact.
-- Apply only after staging backup and review of the existing RLS rules.
begin;
alter table public.vacancies add column if not exists address text;
alter table public.vacancies add column if not exists lat double precision;
alter table public.vacancies add column if not exists lng double precision;
alter table public.vacancies drop constraint if exists vacancies_offline_geo_check;
alter table public.vacancies add constraint vacancies_offline_geo_check check (
  (lat is null and lng is null) or
  (lat is not null and lng is not null and lat between -90 and 90 and lng between -180 and 180
   and nullif(btrim(address),'') is not null and not coalesce(remote,false)));
alter table public.vacancies drop constraint if exists vacancies_offline_address_check;
alter table public.vacancies add constraint vacancies_offline_address_check check (char_length(address) <= 160);
alter table public.events add column if not exists contact text;
alter table public.events drop constraint if exists events_public_contact_check;
alter table public.events add constraint events_public_contact_check check (char_length(contact) <= 120);
comment on column public.events.contact is 'Only the employer contact explicitly approved for publication; never copy applicant contacts or private order/payment contacts.';
create or replace function public.nr_clear_stale_vacancy_geo() returns trigger language plpgsql set search_path=public as $$
begin
  if new.remote or nullif(btrim(new.address),'') is null then
    new.lat := null; new.lng := null;
  elsif tg_op = 'UPDATE' then
    if (new.address is distinct from old.address or new.city is distinct from old.city)
      and new.lat is not distinct from old.lat and new.lng is not distinct from old.lng then
      new.lat := null; new.lng := null;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists nr_clear_stale_vacancy_geo on public.vacancies;
create trigger nr_clear_stale_vacancy_geo before insert or update on public.vacancies
for each row execute function public.nr_clear_stale_vacancy_geo();
commit;
