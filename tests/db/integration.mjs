// Isolated PostgreSQL WASM, NOT hosted Supabase/PostgREST/auth equivalence.
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const db = new PGlite();
const entries=JSON.parse(fs.readFileSync(new URL('./schema-export.json',import.meta.url),'utf8'));
const rows=k=>entries.filter(e=>e.section===k).map(e=>e.details);
const quote=s=>'"'+s.replaceAll('"','""')+'"';
const sql=s=>db.exec(s);
let checks=0;
async function denied(s,pattern){await assert.rejects(()=>sql(s),pattern);checks++;}
const uid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
try {
 await sql(`create role anon; create role authenticated; create role service_role bypassrls; create role authenticator noinherit login; create schema auth; grant usage on schema public,auth to anon,authenticated,service_role;
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;`);
 const cols=rows('columns'), tables=[...new Set(cols.map(c=>c.table_schema+'.'+c.table_name))];
 for(const t of tables){const cc=cols.filter(c=>c.table_schema+'.'+c.table_name===t);await sql(`create table ${t} (${cc.map(c=>`${quote(c.column_name)} ${c.data_type}${c.column_default?' default '+c.column_default:''}${c.is_nullable==='NO'?' not null':''}`).join(',')})`);}
 // Export only selected auth columns, not auth constraints. Synthetic auth PK for new log FK.
 await sql('alter table auth.users add primary key(id);');
 for(const c of rows('constraints_rls').sort((a,b)=>(a.contype==='f')-(b.contype==='f')))await sql(`alter table public.${quote(c.table_name)} add constraint ${quote(c.conname)} ${c.constraint_definition}`);
 for(const t of new Set(rows('constraints_rls').filter(c=>c.relrowsecurity).map(c=>c.table_name)))await sql(`alter table public.${quote(t)} enable row level security`);
 const functions=JSON.parse(fs.readFileSync(new URL('./function-export.json',import.meta.url),'utf8'));
 const signup=functions.find(e=>e.section==='functions'&&e.details.signature==='handle_new_user()').details.definition;
 await sql('create table public.profiles(id uuid primary key references auth.users(id) on delete cascade,email text,is_admin boolean default false); alter table public.profiles enable row level security;');
 for(const f of functions.filter(e=>e.section==='functions'))await sql(f.details.definition);
 for(const f of functions.filter(e=>e.section==='auth_triggers'))await sql(f.details.trigger_definition);
 // Existing data must survive migrations; use the reviewed legacy admin branch too.
 await db.query('insert into auth.users(id,email) values($1,$2)',[uid(90),'umeta-t@murakigumi.co.jp']);
 for(const g of rows('grants'))await sql(`grant ${g.privilege_type} on ${g.table_schema}.${quote(g.table_name)} to ${g.grantee}`);
 for(const p of rows('policies'))await sql(`create policy ${quote(p.policyname)} on public.${quote(p.tablename)} for ${p.cmd} to ${p.roles.join(',')}${p.qual?' using ('+p.qual+')':''}${p.with_check?' with check ('+p.with_check+')':''}`);
 const migration=fs.readFileSync(new URL('../../supabase/schedule-visibility.sql',import.meta.url),'utf8');
 // Exact multiline UTF-8 CSV body from the live metadata export; CRLF preserved.
 const live=JSON.parse(fs.readFileSync(new URL('./signup-live-metadata.json',import.meta.url),'utf8'));
 assert.deepEqual([live.function_name,live.language,live.security_definer,live.settings,live.return_type],['handle_new_user()','plpgsql','true','null','trigger']);checks++;
 const liveSignup=body=>'create or replace function public.handle_new_user() returns trigger language plpgsql security definer as $live$'+body+'$live$';
 const expected=migration.match(/\$expected\$([\s\S]*?)\$expected\$ \|\| E' \\n' \|\| \$expected\$([\s\S]*?)\$expected\$/);
 const normalize=body=>body.replaceAll('\r\n','\n').replace(/^[ \t\n\r]+|[ \t\n\r]+$/g,'');
 assert.equal(normalize(live.function_body),normalize(expected[1]+' \n'+expected[2]));checks++;
 const digest=await db.query("select encode(sha256(convert_to(btrim(replace($1, E'\\r\\n', E'\\n'), E' \\t\\n\\r'), 'UTF8')), 'hex') hash",[live.function_body]);
 assert.equal(digest.rows[0].hash,live.body_sha256);checks++;
 assert.equal(live.body_sha256,'44c72a6cd883c51a85197548195ebd93c174d6dcbf30f14f8fb84a9fc00918b2');checks++;
 // SQL-editor CRLF conversion previously changed the expected literal.
 const gate=migration.slice(0,migration.indexOf('end $review$;')+'end $review$;'.length);
 for(const newline of ['\n','\r\n']){
  await sql(liveSignup(live.function_body));
  await sql(gate.replaceAll('\r\n','\n').replaceAll('\n',newline));
  await sql('rollback');checks++;
 }
 for(const change of [
  liveSignup(live.function_body.replace("new.email = 'umeta-t@murakigumi.co.jp'","new.email <> 'umeta-t@murakigumi.co.jp'")),
  liveSignup(live.function_body)+'; alter function public.handle_new_user() set search_path = public',
  liveSignup(live.function_body)+'; alter function public.handle_new_user() security invoker'
 ]){
  await sql(signup);await sql('alter function public.handle_new_user() reset all');await sql(change);
  await denied(migration,/Review changed signup function/);await sql('rollback');
 }
 await sql(signup);await sql('alter function public.handle_new_user() reset all');
 // Same name with a changed body must NOT pass; transaction rolls back all migration DDL.
 await sql("create or replace function public.handle_new_user() returns trigger language plpgsql security definer as $$begin return new; end$$");
 await denied(migration,/Review changed signup function/);await sql('rollback');
 assert.equal((await db.query("select count(*)::int n from information_schema.columns where table_name='schedules' and column_name='visibility'")).rows[0].n,0);checks++;
 await sql(signup);
 await sql('alter table auth.users disable trigger on_auth_user_created');
 await denied(migration,/Review changed signup trigger binding/);await sql('rollback');
 await sql('alter table auth.users enable trigger on_auth_user_created');
 await sql('create function public.unreviewed_rpc() returns boolean language sql security definer as $$select true$$');
 await denied(migration,/Review unexpected SECURITY DEFINER: unreviewed_rpc/);await sql('rollback');
 await sql('drop function public.unreviewed_rpc()'); // test-only adversarial fixture
 await sql(liveSignup(live.function_body));
 await sql(migration.replaceAll('\r\n','\n').replaceAll('\n','\r\n'));
 await sql(fs.readFileSync(new URL('../../supabase/schedule-notification-logging.sql',import.meta.url),'utf8'));
 await sql(migration); // rerun remains safe after restricted logging functions exist
 // A non-owner Auth-like role can still fire the pre-existing trigger without RPC EXECUTE.
 await sql('create role auth_signup_test; grant usage on schema auth to auth_signup_test; grant insert on auth.users to auth_signup_test; set role auth_signup_test;');
 for(let n=1;n<=5;n++)await db.query('insert into auth.users(id,email) values($1,$2)',[uid(n),`user${n}@example.test`]);
 await sql('reset role');
 assert.equal((await db.query("select has_function_privilege('auth_signup_test','public.handle_new_user()','execute') ok")).rows[0].ok,false);checks++;
 assert.equal((await db.query("select count(*)::int n from public.profiles")).rows[0].n,6);checks++;
 assert.equal((await db.query("select is_admin from public.profiles where id='"+uid(90)+"'")).rows[0].is_admin,true);checks++;
 assert.equal((await db.query("select is_admin from public.profiles where id='"+uid(1)+"'")).rows[0].is_admin,false);checks++;
 assert.deepEqual((await db.query("select proconfig from pg_proc where oid='public.handle_new_user()'::regprocedure")).rows[0].proconfig,['search_path=""']);checks++;
 for(const role of ['anon','authenticated']){assert.equal((await db.query("select has_function_privilege($1,'public.handle_new_user()','execute') ok",[role])).rows[0].ok,false);checks++;}
 for(let n=1;n<=5;n++)await db.query('insert into public.user_profiles(id,email,role,active) values($1,$2,$3,$4)',[uid(n),`user${n}@example.test`,n===4?'管理者':'一般',n!==5]);
 await sql(`insert into public.visibility_memberships values('${uid(2)}','soumu'),('${uid(3)}','executives');`);
 await sql(`select set_config('request.jwt.claim.sub','${uid(1)}',false)`);
 for(const [i,v] of ['public','soumu','executives','private'].entries())await db.query('insert into public.schedules(id,title,schedule_date,visibility) values($1,$2,current_date,$2)',[uid(10+i),v]);
 async function as(n,role='authenticated'){await sql(`reset role; select set_config('request.jwt.claim.sub','${n?uid(n):''}',false); set role ${role};`);}
 for(const [n,want] of [[1,['private','public']],[2,['public','soumu']],[3,['executives','public']],[4,['executives','private','public','soumu']],[5,[]]]){await as(n);assert.deepEqual((await db.query('select visibility from public.schedules order by visibility')).rows.map(r=>r.visibility),want);checks++;}
 await as(1);
 await sql(`update public.user_profiles set role='管理者' where id='${uid(1)}'`);
 assert.equal((await db.query(`select role from public.user_profiles where id='${uid(1)}'`)).rows[0].role,'一般');checks++;
 await denied(`insert into public.visibility_memberships values('${uid(1)}','soumu')`,/row-level security/);
 await denied(`update public.schedules set visibility='soumu' where id='${uid(10)}'`,/row-level security/);
 await denied(`update public.schedules set created_by='${uid(2)}' where id='${uid(10)}'`,/creator is immutable/);
 await denied(`truncate public.schedules`,/permission denied/);
 await denied(`insert into public.schedule_email_logs(recipient_email,subject,body) values('x@example.test','x','x')`,/permission denied/);
 for(const role of ['anon','authenticated']){await as(1,role);await denied(`select public.finish_schedule_email_log('${uid(99)}','sent')`,/permission denied/);await denied(`select public.begin_schedule_email_log('${uid(1)}','{}','${uid(1)}','x','x','x')`,/permission denied/);}
 await sql('reset role');
 await sql(`insert into public.email_recipients(id,name,email) values('${uid(20)}','Recipient','user1@example.test');update public.schedules set email_recipient_id='${uid(20)}' where id='${uid(13)}';`);
 const snapshot=(await db.query(`select to_jsonb(s) s from public.schedules s where id='${uid(13)}'`)).rows[0].s;
 await as(null,'service_role');
 async function begin(actor=1,snap=snapshot){return db.query('select public.begin_schedule_email_log($1,$2::jsonb,$3,$4,$5,$6) id',[uid(actor),JSON.stringify(snap),uid(20),'user1@example.test','Subject','Body']);}
 const log=(await begin()).rows[0].id;checks++;
 await assert.rejects(()=>begin(2),/Schedule unavailable/);checks++;
 await assert.rejects(()=>begin(5),/Schedule unavailable/);checks++;
 await assert.rejects(()=>begin(1,{...snapshot,title:'forged'}),/Schedule unavailable/);checks++;
 assert.equal((await db.query('select public.finish_schedule_email_log($1,$2) ok',[log,'sent'])).rows[0].ok,true);checks++;
 assert.equal((await db.query('select public.finish_schedule_email_log($1,$2) ok',[log,'error'])).rows[0].ok,false);checks++;
 for(const n of [1,2,3,5,4]){await as(n);assert.equal((await db.query('select count(*)::int n from public.schedule_email_logs')).rows[0].n,n===4?1:0);checks++;}
 await as(null,'anon');await denied('select * from public.schedules',/permission denied/);
 console.log(`PASS: ${checks} isolated PostgreSQL assertions; reviewed signup trigger preserved and changed definitions rejected. Not hosted Supabase verification.`);
}finally{await db.close();}
