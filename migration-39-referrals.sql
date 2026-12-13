begin;

-- Приглашения используют отдельный случайный ключ браузера.
create table if not exists public.nr_referral_codes (
  code uuid primary key default gen_random_uuid(),
  profile_hash text not null unique
);

create table if not exists public.nr_referrals (
  invitee_hash text primary key,
  referral_code uuid not null references public.nr_referral_codes(code),
  kind text not null check (kind in ('worker', 'employer')),
  employer_id uuid unique references public.employers(id) on delete cascade,
  created_at timestamptz not null default now(),
  check ((kind = 'employer') = (employer_id is not null))
);

alter table public.nr_referrals add column if not exists business_visit boolean not null default false;
create index if not exists nr_referrals_code_kind on public.nr_referrals(referral_code, kind);
alter table public.nr_referral_codes enable row level security;
alter table public.nr_referrals enable row level security;
revoke all on public.nr_referral_codes, public.nr_referrals from public, anon, authenticated;

create or replace function public.nr_referral_identity(k text) returns text
language sql stable security definer set search_path = ''
as $$
  select case when k ~ '^[a-f0-9]{64}$' then public.nr_hash(k) end
$$;

create or replace function public.nr_referral_dashboard(k text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner_hash text := public.nr_referral_identity(k);
  own_code uuid;
begin
  if owner_hash is null then return null; end if;
  insert into public.nr_referral_codes (profile_hash) values (owner_hash)
    on conflict (profile_hash) do nothing;
  select c.code into own_code from public.nr_referral_codes c where c.profile_hash = owner_hash;
  return jsonb_build_object(
    'code', own_code,
    'workers', (select count(*) from public.nr_referrals where referral_code = own_code and kind = 'worker' and not business_visit),
    'pending_employers', (select count(*) from public.nr_referrals where referral_code = own_code and kind = 'worker' and business_visit),
    'employers', (select count(*) from public.nr_referrals where referral_code = own_code and kind = 'employer'),
    'accepted_kind', (select kind from public.nr_referrals where invitee_hash = owner_hash)
  );
end
$$;

drop function if exists public.nr_referral_accept(text,uuid,text,text);
create or replace function public.nr_track_invite(k text, invitation uuid, business_page boolean, t text)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  receiver text := public.nr_referral_identity(k);
  sender text;
  emp uuid;
  original uuid;
begin
  if receiver is null then return 'identity_required'; end if;
  if invitation is not null then
    select profile_hash into sender from public.nr_referral_codes where code = invitation;
    if sender is null then return 'invalid_invitation'; end if;
    if sender = receiver then return 'self_invite'; end if;
    insert into public.nr_referrals(invitee_hash, referral_code, kind)
      values(receiver, invitation, 'worker') on conflict do nothing;
  end if;
  select referral_code into original from public.nr_referrals where invitee_hash = receiver for update;
  if original is null then return 'no_invitation'; end if;
  if business_page then
    if coalesce(t,'') <> '' then emp := public.nr_emp(t); end if;
    update public.nr_referrals set business_visit = true,
      employer_id = emp, kind = case when emp is null then 'worker' else 'employer' end
      where invitee_hash = receiver and kind = 'worker';
  end if;
  return 'accepted';
exception when unique_violation then return 'already_attributed';
end
$$;
revoke execute on function public.nr_referral_identity(text),
  public.nr_referral_dashboard(text), public.nr_track_invite(text,uuid,boolean,text)
  from public, anon, authenticated;
grant execute on function public.nr_referral_dashboard(text),
  public.nr_track_invite(text,uuid,boolean,text) to anon, authenticated;
commit;
