-- Authorized membership additions ONLY. Run after schedule-visibility.sql.
-- No account creation, role change, activation, or unrelated membership removal.
-- Missing/duplicate/mismatched/inactive account aborts the ENTIRE transaction.
begin;
lock table public.user_profiles in share mode;
lock table auth.users in share mode;
create temporary table approved_memberships(email text primary key, category text not null, user_id uuid) on commit drop;
insert into approved_memberships(email,category) values
 ('saya-o@murakigumi.co.jp','soumu'), -- 大村沙耶
 ('kanako-a@murakigumi.co.jp','soumu'), -- 阿部加奈子
 ('etsuko-a@murakigumi.co.jp','soumu'), -- 阿部悦子
 ('umeta-t@murakigumi.co.jp','soumu'), -- 既存の管理者: roleは変更しない
 ('watanabe-t@murakigumi.co.jp','executives'); -- 渡邊高志: 登録済みとは仮定しない

do $$ declare target record; uid uuid; begin
 for target in select * from approved_memberships loop
  if (select count(*) from auth.users where lower(trim(email))=target.email) <> 1
  or (select count(*) from public.user_profiles where lower(trim(email))=target.email) <> 1 then
   raise exception 'Exactly one auth account AND profile required for %; no memberships applied',target.email;
  end if;
  select id into uid from auth.users where lower(trim(email))=target.email
   and deleted_at is null and (banned_until is null or banned_until <= now());
  if uid is null or not exists(select 1 from public.user_profiles where id=uid and lower(trim(email))=target.email and active) then
   raise exception 'Active matching auth/profile required for %; no memberships applied',target.email;
  end if;
  if target.email='umeta-t@murakigumi.co.jp' and not exists(select 1 from public.user_profiles where id=uid and role='管理者') then
   raise exception 'Existing admin role must be verified; this script never changes roles';
  end if;
  update approved_memberships set user_id=uid where email=target.email;
 end loop;
end $$;
insert into public.visibility_memberships(user_id,category)
 select user_id,category from approved_memberships
 on conflict(user_id,category) do nothing;
-- Verification output is limited to these explicitly approved five accounts.
select a.email,a.category,p.role,p.active
 from approved_memberships a join public.user_profiles p on p.id=a.user_id
 join public.visibility_memberships m on m.user_id=a.user_id and m.category=a.category
 order by a.email;
commit;
