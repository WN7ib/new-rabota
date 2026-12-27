-- Applied to newrabota.site in two steps. Depends on the existing billing and employer RPCs.
alter table public.vacancies add column work_address varchar(180), add column lat double precision, add column lng double precision, add constraint vacancy_pin_valid check ((lat is null and lng is null) or (lat is not null and lng is not null and lat between -90 and 90 and lng between -180 and 180));
CREATE OR REPLACE FUNCTION public.my_vacancy_update(vid uuid, k text, p jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_adult boolean;
begin
  if not public.nr_key_ok(vid, k) then raise exception 'bad key'; end if;
  select coalesce((p->>'adult')::boolean, adult) into v_adult from public.vacancies where id = vid;
  update public.vacancies set
    work_address=case when p ? 'work_address' then nullif(trim(p->>'work_address'),'') else work_address end,
    lat=case when p ? 'lat' then (p->>'lat')::float8 else lat end,
    lng=case when p ? 'lng' then (p->>'lng')::float8 else lng end,
    title = trim(p->>'title'), company = nullif(trim(p->>'company'),''), city = nullif(trim(p->>'city'),''),
    type = coalesce(nullif(p->>'type',''),'Подработка'),
    age_min = case when v_adult then 18 else coalesce((p->>'age_min')::int, 16) end,
    pay = nullif(trim(p->>'pay'),''), remote = coalesce((p->>'remote')::boolean, false),
    description = nullif(trim(p->>'description'),''), contact = trim(p->>'contact'),
    weekend = coalesce((p->>'weekend')::boolean, weekend), split = coalesce((p->>'split')::boolean, split), adult = v_adult,
    status = 'pending', pinned = false, verified = false
  where id = vid and status <> 'closed';
end $function$
;
CREATE OR REPLACE FUNCTION public.nr_site_submit(t text, p jsonb)
 RETURNS TABLE(id uuid, manage_key text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare emp uuid:=public.nr_emp(t); r record;
begin
if emp is null then raise exception 'login required'; end if;
if coalesce(p->>'age_min','') not in ('14','16','18') then raise exception 'age required'; end if;
p:=p||jsonb_build_object('adult',(p->>'age_min')='18');
if coalesce(p->>'title','') !~ '[a-zA-Zа-яА-ЯёЁ]' or length(trim(coalesce(p->>'contact','')))<3 then raise exception 'invalid'; end if;
select * into strict r from public.submit_vacancy(p||jsonb_build_object('expires_at',current_date+30));
update public.vacancies v set employer_id=emp, work_address=nullif(trim(p->>'work_address'),''),lat=(p->>'lat')::float8,lng=(p->>'lng')::float8 where v.id=r.id;
insert into nr_site_billing.posts values(r.id,emp,null);
return query select r.id,r.manage_key;
end $function$
;
create schema nr_friends;
revoke all on schema nr_friends from public,anon,authenticated;
create table nr_friends.members(
 who uuid primary key references public.employers(id), code uuid unique not null default gen_random_uuid(),
 parent uuid references nr_friends.members(who), joined timestamptz not null default now(), check(who<>parent));
create index on nr_friends.members(parent);
create table nr_friends.requests(
 id uuid primary key default gen_random_uuid(), who uuid not null references nr_friends.members(who), cents bigint not null check(cents>0),
 contact varchar(100) not null, state text not null default 'pending' check(state in ('pending','processing','paid','rejected')),
 created timestamptz not null default now(), reviewer uuid, updated timestamptz);
create unique index one_request on nr_friends.requests(who) where state in ('pending','processing');
create table nr_friends.refunds(tx text primary key,seen timestamptz default now());
create view nr_friends.credits as
 select o.id, x.beneficiary, x.lvl,o.price::bigint*x.rate cents
 from public.orders o left join public.vacancies v on v.id=o.vacancy_id
 join nr_friends.members m on m.who=coalesce(o.employer_id,v.employer_id)
 join nr_friends.members direct on direct.who=m.parent
 cross join lateral (values(m.parent,1,10),(direct.parent,2,5)) x(beneficiary,lvl,rate)
 where x.beneficiary is not null and o.status='paid' and o.price>0 and o.created_at>=m.joined
 and o.pay_tx is not null and (o.pay_note='CONFIRMED' or (o.pay_tx like 'yk:%' and o.pay_note='ЮКасса succeeded'))
 and not exists(select from nr_friends.refunds r where r.tx=o.pay_tx);
create function nr_friends.balance(u uuid) returns bigint language sql set search_path='' as $$
 select coalesce((select sum(cents) from nr_friends.credits where beneficiary=u),0)
 -coalesce((select sum(cents) from nr_friends.requests where who=u and state<>'rejected'),0)
$$;
create function public.nr_friends_account(t text,invite uuid default null,withdraw bigint default null,contact text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid:=public.nr_emp(t); sponsor uuid; m nr_friends.members; a bigint;
begin
 if u is null then raise exception 'login required';end if;
 if invite is not null then
  select f.who into sponsor from nr_friends.members f join public.employers e on e.id=u join public.employers s on s.id=f.who
  where f.code=invite and f.who<>u and s.created_at<e.created_at and e.created_at>now()-interval '24 hours'
  and not exists(select from public.orders o left join public.vacancies v on v.id=o.vacancy_id where coalesce(o.employer_id,v.employer_id)=u and o.status='paid');
 end if;
 insert into nr_friends.members(who,parent) values(u,sponsor) on conflict(who) do nothing;
 select * into m from nr_friends.members where who=u for update;
 a:=nr_friends.balance(u);
 if withdraw is not null then
  if withdraw<=0 or withdraw>a or coalesce(trim(contact),'') !~ '^(@[A-Za-z0-9_]{5,32}|[^ @]+@[^ @]+[.][^ @]+)$' or length(contact)>100 then raise exception 'invalid request';end if;
  insert into nr_friends.requests(who,cents,contact)values(u,withdraw,trim(contact));a:=a-withdraw;
 end if;
 return jsonb_build_object('code',m.code,'linked',invite is not null and sponsor is not null and m.parent=sponsor,'available',greatest(0,a),
 'direct',(select count(*) from nr_friends.members where parent=u),
 'second',(select count(*) from nr_friends.members b join nr_friends.members c on c.parent=b.who where b.parent=u),
 'earned',(select coalesce(sum(cents),0) from nr_friends.credits where beneficiary=u),
 'last',(select jsonb_build_object('state',state,'cents',cents) from nr_friends.requests where who=u order by created desc limit 1));
end $$;
create function public.nr_friends_review(req uuid default null,decision text default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare r nr_friends.requests;
begin
 if public.is_admin() is not true then raise exception 'admin only';end if;
 if req is not null then
  select * into strict r from nr_friends.requests where id=req for update;
  if decision is null or not ((r.state='pending' and decision in ('processing','rejected')) or (r.state='processing' and r.reviewer=auth.uid() and decision in ('paid','rejected'))) then raise exception 'invalid transition';end if;
  if decision<>'rejected' and nr_friends.balance(r.who)<0 then raise exception 'refund';end if;
  update nr_friends.requests set state=decision, reviewer=auth.uid(),updated=now() where id=req;
 end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',r1.id,'name',e.name,'contact',r1.contact,'state',r1.state,'mine',r1.reviewer=auth.uid(),'cents',r1.cents,'valid',nr_friends.balance(r1.who)>=0,'orders',(select jsonb_agg(c.id) from nr_friends.credits c where c.beneficiary=r1.who)) order by r1.created) from nr_friends.requests r1 join public.employers e on e.id=r1.who where r1.state in ('pending','processing')),'[]'::jsonb);
end $$;
create function public.nr_friends_refund(txid text) returns boolean language sql security definer set search_path='' as $$insert into nr_friends.refunds(tx) select txid where exists(select from public.orders where pay_tx=txid) on conflict do nothing;select true$$;
revoke all on function public.nr_friends_refund(text) from public,anon,authenticated;
grant execute on function public.nr_friends_refund(text) to service_role;
revoke all on function public.nr_friends_review(uuid,text) from public,anon;
grant execute on function public.nr_friends_review(uuid,text) to authenticated;
revoke all on function public.nr_friends_account(text,uuid,bigint,text) from public;
grant execute on function public.nr_friends_account(text,uuid,bigint,text) to anon,authenticated;
create function public.nr_shift_pin(t text,eid uuid) returns table(lat float8,lng float8) language sql stable security definer set search_path='' as $$select lat,lng from public.events where id=eid and employer_id=public.nr_emp(t)$$;

CREATE OR REPLACE FUNCTION public.emp_event_save(t text, eid uuid, p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare me uuid := public.nr_emp(t); id2 uuid; g double precision[] := public.nr_geo(p);
begin
  if me is null then raise exception 'bad token'; end if;
  if eid is null then
    if (select count(*) from public.events where employer_id = me and created_at > now() - interval '1 day') > 50 then raise exception 'too many'; end if;
    insert into public.events (title, starts_at, place, city, kind, description, capacity, published, listed, employer_id, lat, lng)
    values (trim(p->>'title'), (p->>'starts_at')::timestamptz, nullif(trim(p->>'place'),''), nullif(trim(p->>'city'),''), 'Смена',
      nullif(trim(p->>'description'),''), nullif(p->>'capacity','')::int, true, false, me, g[1], g[2])
    returning events.id into id2;
    return id2;
  end if;
  update public.events set title = trim(p->>'title'), starts_at = (p->>'starts_at')::timestamptz, place = nullif(trim(p->>'place'),''),
    city = nullif(trim(p->>'city'),''), description = nullif(trim(p->>'description'),''), capacity = nullif(p->>'capacity','')::int,
    published = coalesce((p->>'published')::boolean, published),
    lat = case when p->>'clear_pin'='true' then null when g is not null then g[1]
               when place is distinct from nullif(trim(p->>'place'),'') or city is distinct from nullif(trim(p->>'city'),'') then null else lat end,
    lng = case when p->>'clear_pin'='true' then null when g is not null then g[2]
               when place is distinct from nullif(trim(p->>'place'),'') or city is distinct from nullif(trim(p->>'city'),'') then null else lng end
  where events.id = eid and employer_id = me;
  return eid;
end $function$
; notify pgrst,'reload schema';