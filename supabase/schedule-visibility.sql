-- Reviewed signup definition: section,details2.txt. Exact-body/trigger gate below fails closed.
-- Apply after legacy setup, before logging/memberships, in a maintenance window.
-- Never rerun legacy policy scripts afterwards.
begin;

-- Preserve the reviewed Auth signup trigger, not a name-only SECURITY DEFINER allowlist.
-- Only CRLF and surrounding whitespace are normalized. Any body edit requires review.
-- Exact reviewed hashes only. The live metadata export reproduces 44c72a6c...
-- after CRLF-to-LF normalization; the earlier 9fbf54c8... used trimmed CRLF.
-- A hash also avoids SQL-editor/check-out line endings changing the expected literal.
do $review$
declare f record;
begin
 if to_regprocedure('public.handle_new_user()') is not null then
  select p.*, l.lanname into f from pg_proc p join pg_language l on l.oid=p.prolang
   where p.oid='public.handle_new_user()'::regprocedure;
  if f.prorettype <> 'trigger'::regtype or f.pronargs <> 0 or f.prokind <> 'f'
     or f.lanname <> 'plpgsql' or not f.prosecdef
     or (f.proconfig is not null and f.proconfig <> array['search_path=""']::text[])
     or (btrim(replace(f.prosrc, E'\r\n', E'\n'), E' \t\n\r') <> ($expected$begin
  insert into public.profiles (id, email, is_admin)
  values (
    new.id,$expected$ || E' \n' || $expected$    new.email,
    -- ⚠️【重要】管理者にしたいメールアドレスをここで指定
    case when new.email = 'umeta-t@murakigumi.co.jp' then true else false end
  );
  return new;
end;$expected$) and encode(sha256(convert_to(btrim(replace(f.prosrc, E'\r\n', E'\n'), E' \t\n\r'), 'UTF8')), 'hex') not in (
       '9fbf54c8c8dfad0cbc02668b47fd7cd91eeefb89b3277100d0ea2235e0a38d28',
       '44c72a6cd883c51a85197548195ebd93c174d6dcbf30f14f8fb84a9fc00918b2'
     )) then
   raise exception 'Review changed signup function: public.handle_new_user()';
  end if;
  if (select count(*) from pg_trigger where tgfoid=f.oid and not tgisinternal) <> 1
     or not exists(select 1 from pg_trigger where tgfoid=f.oid and not tgisinternal
       and tgrelid='auth.users'::regclass and tgname='on_auth_user_created'
       and tgtype=5 and tgenabled='O' and tgnargs=0 and tgqual is null) then
   raise exception 'Review changed signup trigger binding';
  end if;
  alter function public.handle_new_user() set search_path = '';
  revoke all on function public.handle_new_user() from public,anon,authenticated;
  -- The existing trigger remains attached/enabled. Its owner and body are unchanged.
 end if;
end $review$;
alter table public.schedules add column if not exists visibility text not null default 'public' check (visibility in ('public','soumu','executives','private'));
-- Existing columns are not validated by ADD COLUMN IF NOT EXISTS: enforce invariants too.
alter table public.schedules alter column visibility set default 'public';
alter table public.schedules alter column visibility set not null;
alter table public.schedules drop constraint if exists schedule_visibility_allowed;
alter table public.schedules add constraint schedule_visibility_allowed check (visibility in ('public','soumu','executives','private'));
alter table public.schedules add column if not exists email_recipient_id uuid references public.email_recipients(id) on delete set null;
alter table public.schedules add column if not exists email_group_id uuid references public.email_groups(id) on delete set null;
alter table public.schedules add column if not exists notification_changed text[] not null default '{}';
create table if not exists public.visibility_memberships (
 user_id uuid references public.user_profiles(id) on delete cascade,
 category text check (category in ('soumu','executives')),
 primary key(user_id, category)
);
create or replace function public.is_admin_user(uid uuid) returns boolean language sql stable security definer set search_path = '' as $$
 select exists(select 1 from public.user_profiles where id=uid and active and role='管理者');
$$;
-- Disambiguate the argument from the membership column.
create or replace function public.visibility_access(uid uuid, category text, creator uuid) returns boolean language sql stable security definer set search_path = '' as $$
 select exists(select 1 from public.user_profiles p where p.id=$1 and p.active and
 (p.role='管理者' or $2='public' or ($2='private' and $3=$1) or
 ($2 in ('soumu','executives') and exists(select 1 from public.visibility_memberships m where m.user_id=$1 and m.category=$2))));
$$;
create or replace function public.visibility_schema_version() returns integer language sql stable set search_path = '' as $$ select 1 $$;
create or replace function public.protect_schedule_identity() returns trigger language plpgsql set search_path = '' as $$
begin
 if TG_OP='INSERT' then
  new.created_by := auth.uid();
  new.notification_changed := '{}';
 else
  if new.created_by is distinct from old.created_by then raise exception 'creator is immutable'; end if;
  select coalesce(array_agg(n.key), '{}') into new.notification_changed
  from jsonb_each(to_jsonb(new)) n join jsonb_each(to_jsonb(old)) o on n.key=o.key
  where n.value is distinct from o.value and n.key in ('title','schedule_date','start_time','end_time','assignee_id','assignee_text','schedule_type_id','schedule_type_text','place','place_text','memo');
 end if;
 return new;
end $$;
drop trigger if exists protect_schedule_identity on public.schedules;
create trigger protect_schedule_identity before insert or update on public.schedules for each row execute function public.protect_schedule_identity();
-- Replace ALL policies, including unknown permissive policies on these related tables.
do $$ declare r record; t text; begin
 for r in select tablename,policyname from pg_policies where schemaname='public' and tablename=any(array['schedules','user_profiles','visibility_memberships','departments','master_definitions','master_items','email_recipients','email_groups','email_group_members','schedule_email_logs']) loop
 execute format('drop policy %I on public.%I',r.policyname,r.tablename);
 end loop;
 foreach t in array array['schedules','user_profiles','visibility_memberships','departments','master_definitions','master_items','email_recipients','email_groups','email_group_members','schedule_email_logs'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public, anon',t);
 execute format('revoke all on public.%I from authenticated',t);
 execute format('grant select,insert,update,delete on public.%I to authenticated',t);
 end loop;
end $$;
create policy visibility_read on public.schedules for select to authenticated using (public.visibility_access(auth.uid(),visibility,created_by));
create policy visibility_insert on public.schedules for insert to authenticated with check (created_by=auth.uid() and public.visibility_access(auth.uid(),visibility,created_by));
create policy visibility_update on public.schedules for update to authenticated using (public.visibility_access(auth.uid(),visibility,created_by)) with check (public.visibility_access(auth.uid(),visibility,created_by));
create policy visibility_delete on public.schedules for delete to authenticated using (public.visibility_access(auth.uid(),visibility,created_by));
create policy profiles_read on public.user_profiles for select to authenticated using (id=auth.uid() or public.is_admin_user(auth.uid()));
create policy profiles_admin on public.user_profiles for all to authenticated using(public.is_admin_user(auth.uid())) with check(public.is_admin_user(auth.uid()));
create policy membership_read on public.visibility_memberships for select to authenticated using(user_id=auth.uid() or public.is_admin_user(auth.uid()));
create policy membership_admin on public.visibility_memberships for all to authenticated using(public.is_admin_user(auth.uid())) with check(public.is_admin_user(auth.uid()));
do $$ declare t text; begin
 foreach t in array array['departments','master_definitions','master_items','email_recipients','email_groups','email_group_members'] loop
 execute format('create policy active_read on public.%I for select to authenticated using(public.visibility_access(auth.uid(),''public'',null))',t);
 execute format('create policy admin_write on public.%I for all to authenticated using(public.is_admin_user(auth.uid())) with check(public.is_admin_user(auth.uid()))',t);
 end loop;
end $$;
-- Historical logs contain old plaintext; hide from non-admin even if visibility later widens.
create policy logs_admin_read on public.schedule_email_logs for select to authenticated using(public.is_admin_user(auth.uid()));
revoke insert,update,delete on public.schedule_email_logs from authenticated;
-- Server can check a persisted recipient without exposing other profiles to clients.
create or replace function public.schedule_notification_recipients(schedule_uuid uuid)
returns table(id uuid,name text,email text) language sql stable security definer set search_path = '' as $$
 select distinct r.id,r.name,r.email from public.schedules s join public.email_recipients r on r.active and
 (r.id=s.email_recipient_id or exists(select 1 from public.email_groups g join public.email_group_members gm on gm.group_id=g.id where g.id=s.email_group_id and g.active and gm.recipient_id=r.id))
 where s.id=schedule_uuid and public.visibility_access(auth.uid(),s.visibility,s.created_by)
 and r.email ~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+\.[^[:space:]@,;<>]+$'
 and (s.visibility='public' or exists(select 1 from public.user_profiles p where lower(trim(p.email))=lower(trim(r.email)) and public.visibility_access(p.id,s.visibility,s.created_by)));
$$;
-- Audit includes the reviewed signup function: revoked direct browser execution must stay revoked.
-- Abort if an unexpected callable SECURITY DEFINER exists; review it before deployment.
do $$ declare r record; begin
 for r in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.prosecdef and p.oid not in ('public.is_admin_user(uuid)'::regprocedure, 'public.visibility_access(uuid,text,uuid)'::regprocedure, 'public.schedule_notification_recipients(uuid)'::regprocedure)
 and (has_function_privilege('authenticated',p.oid,'execute') or has_function_privilege('anon',p.oid,'execute')) loop
 raise exception 'Review unexpected SECURITY DEFINER: %',r.signature;
 end loop;
end $$;
revoke all on function public.is_admin_user(uuid),public.visibility_access(uuid,text,uuid),public.schedule_notification_recipients(uuid),public.visibility_schema_version(),public.protect_schedule_identity() from public,anon;
grant execute on function public.is_admin_user(uuid),public.visibility_access(uuid,text,uuid),public.schedule_notification_recipients(uuid),public.visibility_schema_version() to authenticated;
commit;
