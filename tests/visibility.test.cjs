const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
function load(file, imports = {}) {
 const exports = {};
 const code = ts.transpileModule(fs.readFileSync(file,'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
 vm.runInNewContext(code, { exports, require: n => imports[n], process: { env: { NEXT_PUBLIC_SUPABASE_URL: 'https://invalid.example', NEXT_PUBLIC_SUPABASE_ANON_KEY:'test' } }, fetch: () => { throw new Error('Network forbidden in tests'); } });
 return exports;
}
const auth = load('src/lib/visibility.ts');
const a = { id:'a', active:true, role:'一般' }, b = {...a,id:'b'}, admin={...a,role:'管理者'};
const groups=[{user_id:'a',category:'soumu'},{user_id:'a',category:'executives'}];
for (const visibility of ['public','soumu','executives','private']) {
 test('access matrix '+visibility, () => {
  const s={visibility,created_by:'a'};
  assert.equal(auth.canAccess(undefined,groups,s),false);
  assert.equal(auth.canAccess({...admin,active:false},groups,s),false);
  assert.equal(auth.canAccess(admin,[],s),true);
  assert.equal(auth.canAccess(a,groups,s),true);
  assert.equal(auth.canAccess(b,groups,s),visibility==='public');
 });
}
test('private is creator not assignee, unknown values fail closed',()=>{
 assert.equal(auth.canAccess(b,[],{visibility:'private',created_by:'a',owner_id:'b',assignee_id:'b'}),false);
 assert.equal(auth.canAccess(admin,[],{visibility:'unknown',created_by:'a'}),false);
 assert.deepEqual(Array.from(auth.allowedCategories(a,groups)),['public','soumu','executives','private']);
 assert.deepEqual(Array.from(auth.allowedCategories({...a,active:false},groups)),[]);
});
const scheduleId='12345678-1234-1234-1234-123456789abc';
for (const extra of [{text:'secret'},{subject:'spoof'},{recipients:[{email:'attacker@example.com'}]},{previous:{memo:'secret'}},{visibility:'public'}]) test('reject body tampering '+Object.keys(extra)[0],()=> assert.equal(auth.validNotificationRequest({scheduleId,...extra}),false));
test('request schema',()=>{assert.equal(auth.validNotificationRequest({scheduleId}),true); for(const x of [null,[],{}, {scheduleId:'bad'}]) assert.equal(auth.validNotificationRequest(x),false);});
function route(db) { return load('src/app/api/send-schedule-email/route.ts', { '@/lib/visibility':auth, '@supabase/supabase-js':{createClient:()=>db}, 'next/server':{NextResponse:{json:(body, options={})=>({body,status:options.status||200})}} }).POST; }
const request=(body,token='Bearer valid')=>({headers:{get:()=>token},json:async()=>body});
test('API denies missing bearer before DB',async()=>assert.equal((await route({})(request({scheduleId},null))).status,401));
test('API validates bearer with getUser',async()=>assert.equal((await route({auth:{getUser:async()=>({error:'invalid',data:{}})}})(request({scheduleId}))).status,401));
const base={auth:{getUser:async()=>({data:{user:{id:'a'}}})}};
test('API rejects supplied recipient payload',async()=>assert.equal((await route(base)(request({scheduleId,text:'spoof'}))).status,400));
test('API missing migration fails closed',async()=>assert.equal((await route({...base,rpc:async()=>({error:'missing'})})(request({scheduleId}))).status,503));
test('API inactive profile fails closed',async()=>assert.equal((await route({...base,rpc:async()=>({data:1}),from:()=>({select:()=>({eq:()=>({single:async()=>({data:{active:false}})})})})})(request({scheduleId}))).status,403));
test('API hidden schedule returns 404 without sending',async()=>assert.equal((await route({...base,rpc:async()=>({data:1}),from:t=>({select:()=>({eq:()=>({single:async()=>t==='user_profiles'?{data:{active:true}}:{error:'RLS'}})})})})(request({scheduleId}))).status,404));
test('migration replaces permissive policies and protects identity',()=>{
 const sql=fs.readFileSync('supabase/schedule-visibility.sql','utf8');
 for(const text of ['from pg_policies','drop policy %I','creator is immutable','new.created_by := auth.uid()',"set search_path = ''",'revoke all on function','Review unexpected SECURITY DEFINER','revoke insert,update,delete on public.schedule_email_logs']) assert.ok(sql.includes(text),text);
});
