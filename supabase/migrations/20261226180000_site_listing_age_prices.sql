create function nr_site_billing.fee(a integer) returns integer language sql immutable as $$select case when a=18 then 800 when a in (14,16) then 500 end$$;
create or replace function public.nr_site_submit(t text,p jsonb) returns table(id uuid,manage_key text)
language plpgsql security definer set search_path='' as $$
declare emp uuid:=public.nr_emp(t); r record;
begin
if emp is null then raise exception 'login required'; end if;
if coalesce(p->>'age_min','') not in ('14','16','18') then raise exception 'age required'; end if;
p:=p||jsonb_build_object('adult',(p->>'age_min')='18');
if coalesce(p->>'title','') !~ '[a-zA-Zа-яА-ЯёЁ]' or length(trim(coalesce(p->>'contact','')))<3 then raise exception 'invalid'; end if;
select * into strict r from public.submit_vacancy(p||jsonb_build_object('expires_at',current_date+30));
update public.vacancies v set employer_id=emp where v.id=r.id;
insert into nr_site_billing.posts values(r.id,emp,null);
return query select r.id,r.manage_key;
end $$;
create or replace function nr_site_billing.moderate() returns trigger language plpgsql security definer set search_path='' as $$
declare post nr_site_billing.posts; free_id uuid; d date:=(now() at time zone 'Europe/Saratov')::date;
begin
select * into post from nr_site_billing.posts where vid=new.id;
if not found then return new; end if;
if nr_site_billing.fee(new.age_min) is null then raise exception 'age required'; end if;
new.adult:=(new.age_min=18);
if nr_site_billing.fee(new.age_min) is distinct from nr_site_billing.fee(old.age_min) and exists (select from public.orders where vacancy_id=new.id and product='listing' and status in ('new','invoiced','paid')) then raise exception 'listing fee locked'; end if;
if new.employer_id is distinct from post.employer then raise exception 'owner mismatch'; end if;
if old.status='awaiting_payment' and new.status in ('pending','closed','rejected') and exists(select from public.orders where vacancy_id=new.id and product='listing' and status='invoiced') then raise exception 'checkout open'; end if;
if new.status='approved' and old.status<>'approved' then
 if new.title !~ '[a-zA-Zа-яА-ЯёЁ]' then raise exception 'invalid title'; end if;
 if post.until_date is null then
  insert into nr_site_billing.first_post values(post.employer,new.id) on conflict(employer) do nothing returning vid into free_id;
  if free_id is null and not exists(select from public.orders where vacancy_id=new.id and product='listing' and status='paid' and price=nr_site_billing.fee(new.age_min) and pay_tx like 'yk:%') then
   new.status:='awaiting_payment';
   insert into public.orders(vacancy_id,product,price,contact,employer_id,status) values(new.id,'listing',nr_site_billing.fee(new.age_min),new.contact,post.employer,'new') on conflict do nothing;
  else
   post.until_date:=d+29;
   update nr_site_billing.posts set until_date=post.until_date where vid=new.id;
  end if;
 end if;
 if post.until_date<d then raise exception 'listing expired'; end if;
end if;
if new.status='approved' and old.status='approved' and new.expires_at is distinct from old.expires_at then raise exception 'fixed term'; end if;
new.expires_at:=post.until_date;
return new;
end $$;
create or replace function nr_site_billing.activate() returns trigger language plpgsql security definer set search_path='' as $$
begin
if new.status='paid' and old.status<>'paid' then
 if new.price is distinct from (select nr_site_billing.fee(age_min) from public.vacancies where id=new.vacancy_id) or new.price<>old.price or coalesce(new.pay_tx,'') not like 'yk:%' or old.status<>'invoiced' or old.pay_tx is distinct from new.pay_tx then raise exception 'invalid listing payment'; end if;
 update public.vacancies set status='approved' where id=new.vacancy_id and status='awaiting_payment';
elsif new.status='cancelled' and old.status='paid' then
 update public.vacancies set status='closed' where id=new.vacancy_id;
elsif new.status='cancelled' and old.status='invoiced' then
 insert into public.orders(vacancy_id,product,price,contact,employer_id,status) select id,'listing',nr_site_billing.fee(age_min),contact,employer_id,'new' from public.vacancies where id=new.vacancy_id and status='awaiting_payment' on conflict do nothing;
end if;
return new;
end $$;
