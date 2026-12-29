-- New.работа. Settings and future orders only. Previous payments are never rewritten.
do $guard$
begin
 if (select count(*) from public.settings where id=1 and (data#>>'{prices,shift}')::int=500 and (data#>>'{prices,shift_adult}')::int in (800,1000))<>1 then raise exception 'unexpected pricing'; end if;
 if exists(select 1 from nr_site_billing.posts) or exists(select 1 from public.orders where product='listing') or exists(select 1 from public.applications) then raise exception 'review existing billing before switching'; end if;
end $guard$;
update public.settings set data=jsonb_set(data,'{prices,shift_adult}','800'::jsonb),updated_at=now() where id=1;
-- Keep existing function privileges and avoid overwriting unrelated edits.
do $pricing$
declare f text;
begin
 f:=pg_get_functiondef('public.nr_price(text)'::regprocedure);
 if position('when ''shift'' then 1000 when ''shift_adult'' then 1500' in f)=0 then raise exception 'pricing changed';end if;
 execute replace(f,'when ''shift'' then 1000 when ''shift_adult'' then 1500','when ''shift'' then 500 when ''shift_adult'' then 800');
 f:=pg_get_functiondef('public.shift_order_create(text,jsonb)'::regprocedure);
 if position('case when v_type = ''adult'' then ''shift_adult''' in f)=0 then raise exception 'shift changed'; end if;
 f:=replace(f,'case when v_type = ''adult'' then ''shift_adult''','case when v_age = 18 then ''shift_adult''');
 f:=replace(f,'1 000 ₽ за выход каждого человека','тариф по возрасту за выход каждого человека');
 f:=replace(f,'Europe/Moscow','Europe/Saratov');
 f:=replace(f,'по московской дате','по дате Саратова');
 f:=replace(f,'if v_type = ''adult'' then v_age := 18; end if;', 'if v_type = ''adult'' then v_age := 18; end if; if v_type=''split'' and v_age=18 then raise exception ''bad age'';end if;');
 f:=replace(f,'for d in 1..cardinality(v_starts) loop','if p ? ''expected_price'' and pr is distinct from (p->>''expected_price'')::int then raise exception ''price changed''; end if; for d in 1..cardinality(v_starts) loop');
 execute f;
 f:=pg_get_functiondef('public.shift_order_repeat(uuid)'::regprocedure);
 if position('case when src.shift_type = ''adult''' in f)=0 then raise exception 'repeat changed'; end if;
 execute replace(f,'case when src.shift_type = ''adult''','case when src.age_min=18 or src.shift_type = ''adult''');
end $pricing$;
-- Approval includes 30 days. Existing listings would have stopped this migration.
create or replace function nr_site_billing.moderate() returns trigger language plpgsql security definer set search_path='' as $$
declare post nr_site_billing.posts; d date:=(now() at time zone 'Europe/Saratov')::date;
begin
 select * into post from nr_site_billing.posts where vid=new.id;
 if not found then return new; end if;
 if nr_site_billing.fee(new.age_min) is null then raise exception 'age required'; end if;
 new.adult:=(new.age_min=18);
 if new.employer_id is distinct from post.employer then raise exception 'owner mismatch'; end if;
 if new.status='approved' and old.status<>'approved' then
  if new.title !~ '[a-zA-Zа-яА-ЯёЁ]' then raise exception 'invalid title'; end if;
  if post.until_date is null then
   post.until_date:=d+29;
   update nr_site_billing.posts set until_date=post.until_date where vid=new.id;
  end if;
  if post.until_date<d then raise exception 'listing expired'; end if;
 end if;
 if new.status='approved' and old.status='approved' and new.expires_at is distinct from old.expires_at then raise exception 'fixed term'; end if;
 new.expires_at:=post.until_date;
 return new;
end $$;
-- A single candidate confirmation, explicitly agreed with a price. No automatic debit.
alter table public.orders add column hire_application_id uuid;
alter table public.orders add constraint nr_hire_link check ((product='hire')=(hire_application_id is not null));
alter table public.orders drop constraint orders_product_check, add constraint orders_product_check check(product in ('top7','urgent','verify','business','shift','listing','hire'));
create unique index nr_hire_once on public.orders(hire_application_id) where product='hire' and status in ('new','invoiced','paid');
create or replace function nr_site_billing.hire_fee(kind text,age integer) returns integer language sql immutable set search_path='' as $$
 select case when kind in ('Стажировка','Полная','Постоянная','Постоянная работа') then 1000
 when kind='Волонтёрство' then 0 when age between 14 and 17 then 500 when age>=18 then 800 end
$$;
revoke all on function nr_site_billing.hire_fee(text,integer) from public,anon,authenticated;
create or replace function public.nr_hire_quotes(t text)
returns table(application_id uuid, price integer, order_id uuid, order_status text)
language sql stable security definer set search_path='' as $$
 select a.id,coalesce(o.price,nr_site_billing.hire_fee(v.type,a.age)),o.id,o.status
 from public.applications a join public.vacancies v on a.vacancy_id=v.id
 left join public.orders o on o.hire_application_id=a.id and o.product='hire' and o.status<>'cancelled'
 where v.employer_id=public.nr_emp(t) order by a.created_at desc limit 300
$$;
create or replace function public.nr_accept_hire(t text, aid uuid, expected_price integer)
returns uuid language plpgsql security definer set search_path='' as $$
declare emp uuid:=public.nr_emp(t); a public.applications; v public.vacancies; fee integer; oid uuid;
begin
 if emp is null then raise exception 'login required'; end if;
 select * into a from public.applications where id=aid for update;
 select * into v from public.vacancies where id=a.vacancy_id and employer_id=emp for update;
 if not found then raise exception 'application not found'; end if;
 select id into oid from public.orders where hire_application_id=aid and product='hire' and status in ('new','invoiced','paid');
 if found then return oid; end if;
 if v.status<>'approved' or v.expires_at<(now() at time zone 'Europe/Saratov')::date then raise exception 'closed'; end if;
 if a.age is null or a.age<greatest(v.age_min,14) then raise exception 'age required'; end if;
 fee:=nr_site_billing.hire_fee(v.type,a.age);
 if fee is null or expected_price is distinct from fee then raise exception 'price changed'; end if;
 if fee>0 then
   insert into public.orders(vacancy_id,employer_id,product,price,contact,status,hire_application_id)
   values(v.id,emp,'hire',fee,left(v.contact,120),'new',a.id) returning id into oid;
 end if;
 update public.applications set status='accepted' where id=a.id;
 return oid;
end $$;
create or replace function public.emp_app_status(t text, aid uuid, p_status text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if p_status is null or p_status not in ('new','rejected') then raise exception 'confirmation required'; end if;
 update public.applications a set status=p_status from public.vacancies v
 where a.id=aid and v.id=a.vacancy_id and v.employer_id=public.nr_emp(t) and a.status<>'accepted';
 if not found then raise exception 'unavailable'; end if;
end $$;
revoke all on function public.nr_hire_quotes(text),public.nr_accept_hire(text,uuid,integer) from public;
grant execute on function public.nr_hire_quotes(text),public.nr_accept_hire(text,uuid,integer) to anon,authenticated;
notify pgrst,'reload schema';
