create schema if not exists nr_auth;
revoke all on schema nr_auth from public,anon,authenticated;
grant usage on schema nr_auth to service_role;
create table nr_auth.identities (
 subject text primary key, kind text not null check(kind in ('password','vk')),
 employer_id uuid not null references public.employers(id) on delete cascade,
 verifier text, unique(employer_id,kind),
 check ((kind='vk' and verifier is null) or (kind='password' and verifier is not null and length(verifier)=97))
);
create table nr_auth.limits (bucket text primary key, since timestamptz not null, n int not null);
alter table nr_auth.identities enable row level security;
alter table nr_auth.limits enable row level security;
revoke all on nr_auth.identities,nr_auth.limits from public,anon,authenticated;
grant select,insert on nr_auth.identities to service_role;
grant select,insert,update,delete on nr_auth.limits to service_role;
create function public.nr_access_v1(op text,subj text,ipkey text,proof text,sess text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare eid uuid; target uuid; tok text; x nr_auth.identities%rowtype; hits int; k text;
begin
 if op='guard' then
   delete from nr_auth.limits where since<now()-interval '15 minutes';
   foreach k in array array['all','ip:'||ipkey,'id:'||subj] loop
     insert into nr_auth.limits as l values(k,now(),1) on conflict(bucket) do update set n=l.n+1 returning n into hits;
     if hits>(case when k='all' then 1000 when k like 'ip:%' then 80 else 15 end) then return '{"error":"limit"}'; end if;
   end loop;
   return '{"ok":true}';
 end if;
 if op='methods' then
   eid:=public.nr_emp(sess);
   if eid is null then return '{"error":"session"}'; end if;
   return jsonb_build_object('password',exists(select from nr_auth.identities where employer_id=eid and kind='password'),'vk',exists(select from nr_auth.identities where employer_id=eid and kind='vk'));
 end if;
 if subj is null or subj !~ '^(password|vk):[0-9a-f]{64}$' then return '{"error":"input"}'; end if;
 select * into x from nr_auth.identities where subject=subj;
 if op='lookup' then return jsonb_build_object('hash',x.verifier); end if;
 if op in ('link','vklink') then
   target:=public.nr_emp(sess);
   if target is null then return '{"error":"session"}'; end if;
 end if;
 if op='login' and subj like 'password:%' then
   if x.verifier is null or proof is distinct from x.verifier then return '{"error":"invalid"}'; end if;
   eid:=x.employer_id;
 elsif op='vk' and subj like 'vk:%' and x.employer_id is not null then eid:=x.employer_id;
 elsif (op in ('register','link') and subj like 'password:%' and proof is not null)
    or (op in ('vk','vklink') and subj like 'vk:%' and proof is null) then
   if x.employer_id is not null then return '{"error":"used"}'; end if;
   eid:=target;
   if eid is null then insert into public.employers(name) values('Работодатель') returning id into eid; end if;
   insert into nr_auth.identities values(subj,split_part(subj,':',1),eid,proof);
   if target is not null then return '{"linked":true}'; end if;
 else return '{"error":"input"}'; end if;
 tok:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
 insert into public.emp_sessions(token_hash,employer_id) values(public.nr_hash(tok),eid);
 return jsonb_build_object('token',tok);
exception when unique_violation then return '{"error":"used"}';
end $$;
revoke all on function public.nr_access_v1(text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.nr_access_v1(text,text,text,text,text) to service_role;