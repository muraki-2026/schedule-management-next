-- Apply only after operator consents to server service-role credential risk.
-- Apply after schedule-visibility.sql. No keys/JWTs or custom roles are created.
-- Only server RPC calls use the credential; user reads remain user-scoped.
begin;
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
grant execute on function public.begin_schedule_email_log(uuid,jsonb,uuid,text,text,text), public.finish_schedule_email_log(uuid,text) to service_role;
-- No additional table privileges are granted here. service_role already bypasses RLS.
commit;
