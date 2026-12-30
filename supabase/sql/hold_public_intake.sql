-- Optional temporary hold. Keep reads, existing orders and the employer login available.
-- To resume after relocation set settings.data.intake_hold to false.
create or replace function nr_site_billing.intake_hold() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if current_setting('role',true) in ('anon','authenticated') and
    (select data->>'intake_hold' from public.settings where id=1)='true' then
   raise exception 'public intake temporarily closed';
 end if;
 return new;
end $$;
create trigger hold_new_applications before insert on public.applications for each row execute function nr_site_billing.intake_hold();
create trigger hold_new_vacancies before insert on public.vacancies for each row execute function nr_site_billing.intake_hold();
create trigger hold_new_shift_orders before insert on public.orders for each row when(new.product='shift') execute function nr_site_billing.intake_hold();
update public.settings set data=jsonb_set(data,'{intake_hold}','true'::jsonb),updated_at=now() where id=1;
