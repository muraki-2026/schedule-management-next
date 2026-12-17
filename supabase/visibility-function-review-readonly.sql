-- Metadata only, no user rows or credentials. Run ONLY this file to review blockers.
begin transaction read only;
select n.nspname as schema_name, p.oid::regprocedure as signature, pg_get_functiondef(p.oid) as definition
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and (p.oid=to_regprocedure('public.handle_new_user()') or p.oid=to_regprocedure('public.is_admin_user(uuid)'));
select t.tgname, pg_get_triggerdef(t.oid,true) as trigger_definition, p.oid::regprocedure as function_signature
from pg_trigger t join pg_proc p on p.oid=t.tgfoid
where t.tgrelid='auth.users'::regclass and not t.tgisinternal;
select column_name,data_type,is_nullable,column_default from information_schema.columns
where table_schema='public' and table_name='profiles' order by ordinal_position;
select c.relrowsecurity,c.relforcerowsecurity,k.conname,pg_get_constraintdef(k.oid) as definition
from pg_class c join pg_namespace n on n.oid=c.relnamespace left join pg_constraint k on k.conrelid=c.oid
where n.nspname='public' and c.relname='profiles';
select policyname,roles,cmd,qual,with_check from pg_policies where schemaname='public' and tablename='profiles';
commit;
