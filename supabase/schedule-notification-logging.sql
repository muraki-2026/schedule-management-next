-- BLOCKED: custom JWT provisioning is NOT verified for this Supabase project.
-- Do not apply/enable notifications until a supported credential architecture is chosen.
-- See docs/visibility-final-review-ja.md; this SQL creates NO JWT/API key.
-- Apply after schedule-visibility.sql, before enabling the new notification API.
-- Server credential must be a short-lived JWT with role=schedule_log_writer,
-- issued by the authorized project operator. NEVER use anon/authenticated/service_role.
begin;
do $$ begin
 if not exists (select 1 from pg_roles where rolname='schedule_log_writer') then
  create role schedule_log_writer nologin noinherit;
 end if;
 if exists (select 1 from pg_roles where rolname='schedule_log_writer' and (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolcanlogin or rolinherit))
 or exists (select 1 from pg_auth_members where member='schedule_log_writer'::regrole) then
  raise exception 'schedule_log_writer must be a dedicated unprivileged NOLOGIN NOINHERIT role';
 end if;
end $$;
grant schedule_log_writer to authenticator;
grant usage on schema public to schedule_log_writer;
do $$ begin
 if has_schema_privilege('schedule_log_writer','public','CREATE') then
  raise exception 'Unsafe inherited PUBLIC schema CREATE privilege; operator must review schema grants first';
 end if;
end $$;
revoke all on public.schedule_email_logs from schedule_log_writer;
do $$ declare r record; begin
 for r in select c.oid,c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind in ('r','p','v','m','f') loop
  if has_table_privilege('schedule_log_writer',r.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then
   raise exception 'Unexpected writer table/view privilege: %; review grants before deployment',r.relname;
  end if;
 end loop;
end $$;
alter table public.schedule_email_logs add column if not exists requested_by uuid references auth.users(id) on delete set null;

create or replace function public.begin_schedule_email_log(actor uuid, schedule_snapshot jsonb, recipient_uuid uuid, recipient_address text, mail_subject text, mail_body text)
returns uuid language plpgsql security definer set search_path='' as $$
declare s public.schedules; r public.email_recipients; log_id uuid;
begin
 -- Only trusted server calls this function; actor comes from verified getUser(), not JSON.
 select * into s from public.schedules where id=(schedule_snapshot->>'id')::uuid for share;
 if not found or to_jsonb(s) is distinct from schedule_snapshot
 or not public.visibility_access(actor,s.visibility,s.created_by) then
  raise exception 'Schedule unavailable or changed';
 end if;
 select * into r from public.email_recipients where id=recipient_uuid and active;
 if not found or r.email is distinct from recipient_address or r.email !~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+\.[^[:space:]@,;<>]+$'
 or not (r.id=s.email_recipient_id or exists(select 1 from public.email_groups g join public.email_group_members gm on gm.group_id=g.id where g.id=s.email_group_id and g.active and gm.recipient_id=r.id))
 or not (s.visibility='public' or exists(select 1 from public.user_profiles p where lower(trim(p.email))=lower(trim(r.email)) and public.visibility_access(p.id,s.visibility,s.created_by))) then
  raise exception 'Recipient unavailable';
 end if;
 insert into public.schedule_email_logs(schedule_id,requested_by,recipient_name,recipient_email,subject,body,status)
 values(s.id,actor,r.name,r.email,mail_subject,mail_body,'pending') returning id into log_id;
 return log_id;
end $$;
create or replace function public.finish_schedule_email_log(log_uuid uuid, outcome text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if outcome not in ('sent','error','unknown','cancelled') or outcome is null then raise exception 'Invalid outcome'; end if;
 update public.schedule_email_logs set status=outcome,
 sent_at=case when outcome='sent' then now() else null end,
 error_message=case outcome when 'error' then 'Mail provider rejected the request' when 'unknown' then 'Delivery outcome unknown; do not retry automatically' when 'cancelled' then 'Authorization or schedule changed before sending' else null end
 where id=log_uuid and status='pending';
 return found;
end $$;
revoke all on function public.begin_schedule_email_log(uuid,jsonb,uuid,text,text,text), public.finish_schedule_email_log(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.begin_schedule_email_log(uuid,jsonb,uuid,text,text,text), public.finish_schedule_email_log(uuid,text) to schedule_log_writer;
-- No table privileges or log-reading RPC are granted to the writer.
commit;
