-- Read-only: one result table; export all rows as CSV. No user records or credentials.
select 'columns'::text as section, row_to_json(report_row)::text as details from (
select table_schema,table_name,column_name,data_type,udt_schema,udt_name,is_nullable,column_default
from information_schema.columns
where (table_schema='public' and table_name in ('schedules','user_profiles','departments','master_definitions','master_items','email_recipients','email_groups','email_group_members','schedule_email_logs','visibility_memberships'))
   or (table_schema='auth' and table_name='users' and column_name in ('id','email','deleted_at','banned_until'))
order by table_schema,table_name,ordinal_position
) report_row
union all
select 'constraints_rls'::text as section, row_to_json(report_row)::text as details from (
select n.nspname as schema_name,c.relname as table_name,c.relrowsecurity,c.relforcerowsecurity,
 con.conname,con.contype,pg_get_constraintdef(con.oid) as constraint_definition
from pg_class c join pg_namespace n on n.oid=c.relnamespace
left join pg_constraint con on con.conrelid=c.oid
where n.nspname='public' and c.relname in ('schedules','user_profiles','departments','master_definitions','master_items','email_recipients','email_groups','email_group_members','schedule_email_logs','visibility_memberships')
order by c.relname,con.conname
) report_row
union all
select 'policies'::text as section, row_to_json(report_row)::text as details from (
select schemaname,tablename,policyname,roles,cmd,qual,with_check from pg_policies
where schemaname='public' order by tablename,policyname
) report_row
union all
select 'functions'::text as section, row_to_json(report_row)::text as details from (
select n.nspname as schema_name,p.oid::regprocedure::text as signature,p.prosecdef,
 has_function_privilege('anon',p.oid,'execute') as anon_execute,
 has_function_privilege('authenticated',p.oid,'execute') as authenticated_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' order by signature
) report_row
union all
select 'triggers'::text as section, row_to_json(report_row)::text as details from (
select event_object_table,trigger_name,action_timing,event_manipulation,action_statement
from information_schema.triggers where trigger_schema='public' order by event_object_table,trigger_name
) report_row
union all
select 'grants'::text as section, row_to_json(report_row)::text as details from (
select grantee,table_schema,table_name,privilege_type from information_schema.table_privileges
where table_schema='public' and grantee in ('PUBLIC','anon','authenticated','schedule_log_writer')
order by grantee,table_name,privilege_type
) report_row
union all
select 'views'::text as section, row_to_json(report_row)::text as details from (
select n.nspname as schema_name,c.relname,c.relkind,c.reloptions
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relkind in ('v','m','f') order by c.relname
) report_row
union all
select 'roles'::text as section, row_to_json(report_row)::text as details from (
select rolname,rolcanlogin,rolinherit,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,
 has_schema_privilege(oid,'public','CREATE') as public_schema_create,
 has_schema_privilege(oid,'public','USAGE') as public_schema_usage
from pg_roles where rolname in ('schedule_log_writer','authenticator')
) report_row
union all
select 'role_memberships'::text as section, row_to_json(report_row)::text as details from (
select parent.rolname as granted_role,member.rolname as member_role
from pg_auth_members m join pg_roles parent on parent.oid=m.roleid join pg_roles member on member.oid=m.member
where parent.rolname='schedule_log_writer' or member.rolname in ('schedule_log_writer','authenticated','anon')
) report_row;
