const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
function load(file, imports, globals = {}) {
 const exports = {};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
  {exports,require:n=>imports[n],...globals});
 return exports;
}
const validation=load('src/lib/visibility.ts',{});
const scheduleId='12345678-1234-1234-1234-123456789abc';
function fixture(options={}) {
 const events=[]; let recipientChecks=0; let writes=0;
 const schedule={id:scheduleId,title:'Persisted title',memo:'Persisted memo',schedule_date:'2026-12-17',visibility:'private',created_by:'verified-user'};
 const recipients=[{id:'r1',name:'Approved',email:'approved@example.com'},...(options.two?[{id:'r2',name:'Second',email:'second@example.com'}]:[])];
 const db={auth:{getUser:async()=>({data:{user:{id:'verified-user'}}})},rpc:async(name)=>{
  if(name==='visibility_schema_version')return {data:1};
  recipientChecks++;
  return {data:options.revokedAt===recipientChecks?[]:recipients};
 },from:table=>({select:()=>table==='master_items'?Promise.resolve({data:[]}):({eq:()=>({single:async()=>({data:table==='user_profiles'?{active:true}:schedule})})})})};
 const logger={rpc:async(name,args)=>{
  events.push({name,args});
  if(name==='begin_schedule_email_log') {
   writes++;
   if(options.beginFails || (options.secondBeginFails && writes===2))return {error:{message:'DO NOT LEAK DB ERROR'}};
   return {data:'log-'+writes};
  }
  if(options.finishThrows)throw new Error('DO NOT LEAK SECRET');
  return options.finishFails?{error:'DB unavailable'}:{data:true};
 }};
 const env={NEXT_PUBLIC_SUPABASE_URL:'https://invalid.example',NEXT_PUBLIC_SUPABASE_ANON_KEY:'public-test',RESEND_API_KEY:'test-mail',EMAIL_FROM:'test@example.com',...(!options.noWriter?{SUPABASE_SERVICE_ROLE_KEY:'writer-test'}:{})};
 const createClient=(url,key,config)=>key==='writer-test'?logger:db;
 const helper=load('src/lib/schedule-log-server.ts',{'server-only':{},'@supabase/supabase-js':{createClient}},{process:{env}});
 const POST=load('src/app/api/send-schedule-email/route.ts',{
  '@/lib/visibility':validation,'@/lib/schedule-log-server':helper,'@supabase/supabase-js':{createClient},
  'next/server':{NextResponse:{json:(body,init={})=>({body,status:init.status||200})}}
 },{process:{env},fetch:async(url,init)=>{events.push({name:'send',body:JSON.parse(init.body)});if(options.networkThrows)throw Error('network');return {ok:!options.providerRejects};}}).POST;
 return {events,run:()=>POST({headers:{get:()=> 'Bearer user-test'},json:async()=>({scheduleId})})};
}
test('server persists pending then sent using only verified actor and saved content',async()=>{
 const f=fixture(); const r=await f.run(); assert.equal(r.status,200);
 assert.deepEqual(f.events.map(e=>e.name),['begin_schedule_email_log','send','finish_schedule_email_log']);
 assert.equal(f.events[0].args.actor,'verified-user'); assert.match(f.events[0].args.mail_body,/Persisted memo/);
 assert.equal(f.events[2].args.outcome,'sent');assert.equal(r.body.results[0].logSaved,true);
 assert.equal(JSON.stringify(r).includes('Persisted memo'),false);
});
test('provider rejection is persistently logged as error',async()=>{const f=fixture({providerRejects:true});const r=await f.run();assert.equal(f.events[2].args.outcome,'error');assert.equal(r.body.results[0].ok,false);assert.equal(r.body.results[0].logSaved,true);});
for(const options of [{beginFails:true},{noWriter:true}])test('missing logging capability fails closed before mail '+JSON.stringify(options),async()=>{const f=fixture(options);const r=await f.run();assert.equal(r.status,503);assert.equal(f.events.some(e=>e.name==='send'),false);assert.equal(JSON.stringify(r).includes('DO NOT LEAK'),false);});
for(const options of [{finishFails:true},{finishThrows:true}])test('post-send persistence failure reports accepted delivery honestly and stops '+JSON.stringify(options),async()=>{const f=fixture({...options,two:true});const r=await f.run();assert.equal(r.status,503);assert.equal(r.body.results[0].delivery,'sent');assert.equal(r.body.results[0].logSaved,false);assert.equal(f.events.filter(e=>e.name==='send').length,1);});
test('network ambiguity is logged unknown, not falsely failed, and stops',async()=>{const f=fixture({networkThrows:true,two:true});const r=await f.run();assert.equal(r.status,502);assert.equal(f.events[2].args.outcome,'unknown');assert.equal(r.body.results[0].delivery,'unknown');assert.equal(f.events.filter(e=>e.name==='send').length,1);});
test('revocation after pending log cancels without sending',async()=>{const f=fixture({revokedAt:3});const r=await f.run();assert.equal(r.status,409);assert.equal(f.events.some(e=>e.name==='send'),false);assert.equal(f.events[1].args.outcome,'cancelled');});
test('partial send results survive a later logging failure',async()=>{const f=fixture({two:true,secondBeginFails:true});const r=await f.run();assert.equal(r.status,503);assert.equal(r.body.results.length,1);assert.equal(r.body.results[0].delivery,'sent');assert.equal(f.events.filter(e=>e.name==='send').length,1);});
test('server helper is RPC only; browser roles cannot write or forge outcomes',()=>{
 const sql=fs.readFileSync('supabase/schedule-notification-logging.sql','utf8');
 for(const text of ['from public,anon,authenticated,service_role','to service_role',"set search_path=''",'public.visibility_access(actor',"status='pending'",'to_jsonb(s) is distinct from schedule_snapshot'])assert.ok(sql.includes(text),text);
 const route=fs.readFileSync('src/app/api/send-schedule-email/route.ts','utf8');assert.ok(!route.includes('SERVICE_ROLE_KEY'));
 const page=fs.readFileSync('src/app/page.tsx','utf8');assert.ok(!page.includes('SUPABASE_SERVICE_ROLE_KEY'));assert.ok(page.includes('履歴更新失敗'));
});
test('approved membership script is additive, atomic, validates accounts and preserves admin',()=>{
 const sql=fs.readFileSync('supabase/visibility-memberships-approved.sql','utf8');
 for(const email of ['saya-o','kanako-a','etsuko-a','umeta-t','watanabe-t'])assert.ok(sql.includes(email+'@murakigumi.co.jp'));
 for(const text of ['begin;','commit;','raise exception','on conflict(user_id,category) do nothing','and active',"role='管理者'",'deleted_at is null'])assert.ok(sql.includes(text));
 assert.ok(!/\b(update|delete from|insert into)\s+(public\.)?user_profiles/i.test(sql));assert.ok(!/delete from\s+public.visibility_memberships/i.test(sql));
});

test('privileged client is private and exposes exactly two fixed RPC capabilities',()=>{
 const helper=load('src/lib/schedule-log-server.ts',{'server-only':{},'@supabase/supabase-js':{createClient:(url,key,config)=>{
  assert.equal(key,'server-secret');assert.equal(config.auth.persistSession,false);assert.equal(config.auth.autoRefreshToken,false);
  return {rpc:(name,args)=>({name,args})};
 }}},{process:{env:{SUPABASE_SERVICE_ROLE_KEY:'server-secret'}}});
 const logger=helper.createScheduleLogger('https://invalid.example');
 assert.deepEqual(Object.keys(logger),['begin','finish']);
 assert.equal(logger.begin({actor:'verified'}).name,'begin_schedule_email_log');
 assert.equal(logger.finish('id','sent').name,'finish_schedule_email_log');
 const source=fs.readFileSync('src/lib/schedule-log-server.ts','utf8');
 assert.ok(source.includes("import 'server-only'"));assert.ok(!source.includes('.from('));assert.ok(!source.includes('global:'));
});
test('all authorization and content reads remain on independent user client',()=>{
 const route=fs.readFileSync('src/app/api/send-schedule-email/route.ts','utf8');
 for(const text of ['db.auth.getUser(authorization.slice(7))',"db.from('user_profiles')","db.from('schedules')","db.from('master_items')","db.rpc('visibility_schema_version')","db.rpc('schedule_notification_recipients'",'actor: auth.user.id','validNotificationRequest(body)'])assert.ok(route.includes(text),text);
 assert.ok(route.indexOf('createScheduleLogger(url)')>route.indexOf("db.from('master_items')"));
 assert.ok(!route.includes('logger.from'));assert.ok(!route.includes('logger.rpc'));
});
