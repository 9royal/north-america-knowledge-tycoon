import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { handleGoogleAuth, verifiedGoogleTeacherRequest } from '../server/google-identity.mjs';
import { handleApi } from '../server/classroom-service.mjs';
import { createMigratedD1 } from './helpers/sqlite-d1.mjs';
import bank from '../server/question-bank.json' with {type:'json'};

const ORIGIN='https://game.example.test';
const CLIENT='example-test.apps.googleusercontent.com';
const validEmail='allowed@gmail.com';
const sharedEmail='second@school.example';
const DEFAULT={GOOGLE_CLIENT_ID:CLIENT,TEACHER_ALLOWED_EMAILS:validEmail+','+sharedEmail,TEACHER_SESSION_SECRET:'test-only-teacher-secret-never-production-use',CLASSROOM_SECRET:'test-only-classroom-secret-never-production-use',TEACHER_ID_STYLE:'shared',TEACHER_SHARED_ID:'na-shared-teachers-v1'};
const TIME=Date.parse('2026-12-24T06:00:00Z');
const keypair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const pub={...await crypto.subtle.exportKey('jwk',keypair.publicKey),kid:'fake-google-key',alg:'RS256',use:'sig'};
const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
const fetcher=async url=>{assert.equal(url,'https://www.googleapis.com/oauth2/v3/certs');return new Response(JSON.stringify({keys:[pub]}),{headers:{'cache-control':'max-age=3600'}});};
function request(path,{method='GET',cookie,body,origin,host=ORIGIN,headers={}}={}){
  const h=new Headers(headers);
  if(cookie)h.set('Cookie',cookie);
  if(method==='POST')h.set('Origin',origin??host);
  if(body!==undefined)h.set('Content-Type','application/json');
  return new Request(host+path,{method,headers:h,...(body===undefined?{}:{body:JSON.stringify(body)})});
}
function pickCookie(response,name){return response.headers.getSetCookie().find(v=>v.startsWith(name+'='))?.split(';')[0];}
const CHALLENGE='__Host-na_google_nonce_v2',SESSION='__Host-na_teacher_v2';
async function signed(nonce,changes={},headerChanges={},signer=keypair.privateKey){
  const header=b64({alg:'RS256',kid:pub.kid,...headerChanges});
  const claim=b64({iss:'https://accounts.google.com',aud:CLIENT,sub:'1234567890',email:validEmail,email_verified:true,iat:TIME/1000,exp:TIME/1000+3600,nonce,...changes});
  const content=header+'.'+claim;
  return content+'.'+Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',signer,Buffer.from(content))).toString('base64url');
}
function fixture(env={}) {
  env={...DEFAULT,...env};
  let clock=TIME;
  const options={now:()=>clock,fetcher};
  const auth=(path,opts={})=>handleGoogleAuth(request(path,opts),env,options);
  async function challenge(){const res=await auth('/api/auth/config');assert.equal(res.status,200);const {nonce,clientId}=await res.json();assert.equal(clientId,CLIENT);return {nonce,cookie:pickCookie(res,CHALLENGE),res};}
  const login=(cookie,credential,extra={})=>auth('/api/auth/google',{method:'POST',cookie,body:{credential},...extra});
  async function session(changes={}){const {nonce,cookie}=await challenge();const response=await login(cookie,await signed(nonce,changes));assert.equal(response.status,200);return {cookie:pickCookie(response,SESSION),response};}
  const verify=(path,opts={})=>verifiedGoogleTeacherRequest(request(path,opts),env,options);
  return {env,options,auth,challenge,login,session,verify,advance(ms){clock+=ms;}};
}
test('config issues fresh signed nonce cookie; approved Gmail creates only server-signed secure session',async()=>{
  const f=fixture(),c=await f.challenge(),c2=await f.challenge();
  assert.notEqual(c.nonce,c2.nonce);assert.match(c.res.headers.get('cache-control'),/no-store/);
  assert.match(c.res.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Lax/);
  const credential=await signed(c.nonce);
  const login=await f.login(c.cookie,credential);
  assert.equal(login.status,200);
  assert.deepEqual(await login.json(),{ok:true});
  assert.ok(!login.headers.get('set-cookie').includes(credential));
  assert.match(login.headers.get('set-cookie'),/Max-Age=14400; HttpOnly; Secure; SameSite=Lax/);
  assert.ok(login.headers.getSetCookie().some(v=>v.startsWith(CHALLENGE+'=;')&&v.includes('Max-Age=0')));
  const req=await f.verify('/api/me',{cookie:pickCookie(login,SESSION)});
  assert.equal(req.headers.get('oai-authenticated-user-id'),DEFAULT.TEACHER_SHARED_ID);
  assert.equal(req.headers.get('oai-authenticated-user-email'),validEmail);
});
for(const [label,changes] of Object.entries({
  'wrong issuer':{iss:'https://evil.example'},'wrong audience':{aud:'other.apps.googleusercontent.com'},
  'wrong authorized party':{azp:'other.apps.googleusercontent.com'},'expired':{exp:TIME/1000-1},
  'future iat':{iat:TIME/1000+121},'old iat':{iat:TIME/1000-3601},
  'future nbf':{nbf:TIME/1000+121},'wrong nonce':{nonce:'bad-nonce'},
  'unverified email':{email_verified:false},'unapproved email':{email:'visitor@gmail.com'},
  'school account missing hosted domain':{email:sharedEmail},'school account mismatched domain':{email:sharedEmail,hd:'other.example'},
  'missing subject':{sub:''}
})){
  test('rejects '+label,async()=>{const f=fixture(),c=await f.challenge();const res=await f.login(c.cookie,await signed(c.nonce,changes));assert.equal(res.status,401);assert.equal(pickCookie(res,SESSION),undefined);});
}
test('rejects wrong signature or JWT algorithm',async()=>{
  const f=fixture(),c=await f.challenge();
  const other=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['sign','verify']);
  assert.equal((await f.login(c.cookie,await signed(c.nonce,{}, {},other.privateKey))).status,401);
  assert.equal((await f.login(c.cookie,await signed(c.nonce,{}, {alg:'none'}))).status,401);
});
test('challenge is required, bound to correct host and expires',async()=>{
  const f=fixture(),c=await f.challenge(),jwt=await signed(c.nonce);
  assert.equal((await f.login(undefined,jwt)).status,401);
  assert.equal((await f.login(c.cookie,jwt,{host:'https://another.example.test'})).status,401);
  f.advance(301000);assert.equal((await f.login(c.cookie,jwt)).status,401);
});
test('cross-origin, forged headers and malformed cookies cannot authenticate',async()=>{
  const f=fixture(),c=await f.challenge(),jwt=await signed(c.nonce);
  const wrong=await f.login(c.cookie,jwt,{origin:'https://attacker.example'});
  assert.equal(wrong.status,403);
  assert.equal((await f.auth('/api/auth/config',{headers:{'sec-fetch-site':'cross-site'}})).status,403);
  const forged={'oai-authenticated-user-id':'admin','oai-authenticated-user-email':validEmail,'cf-access-jwt-assertion':'fake'};
  const denied=await f.verify('/api/me',{headers:forged,cookie:SESSION+'=fake'});
  for(const k of Object.keys(forged))assert.equal(denied.headers.get(k),null);
  const session=await f.session();
  assert.equal((await f.verify('/api/teacher/rooms',{method:'POST',cookie:session.cookie,origin:'https://attacker.example',headers:forged})).headers.get('oai-authenticated-user-id'),null);
});
test('session expires, is origin-bound, and account removed from allowlist immediately fails',async()=>{
  const f=fixture(),s=await f.session();
  assert.equal((await f.verify('/api/me',{cookie:s.cookie,host:'https://other.example.test'})).headers.get('oai-authenticated-user-id'),null);
  const removed=fixture({TEACHER_ALLOWED_EMAILS:sharedEmail});
  assert.equal((await removed.verify('/api/me',{cookie:s.cookie})).headers.get('oai-authenticated-user-id'),null);
  f.advance(14400000);
  assert.equal((await f.verify('/api/me',{cookie:s.cookie})).headers.get('oai-authenticated-user-id'),null);
});
test('logout clears session and challenge; missing configuration or same secret fail closed',async()=>{
  const f=fixture(),s=await f.session();
  const response=await f.auth('/api/auth/logout',{method:'POST',cookie:s.cookie});
  assert.equal(response.status,200);assert.equal(response.headers.getSetCookie().length,4);
  assert.ok(response.headers.getSetCookie().every(v=>v.includes('Max-Age=0')));
  for(const env of [{TEACHER_SESSION_SECRET:''},{TEACHER_SESSION_SECRET:DEFAULT.CLASSROOM_SECRET},{TEACHER_SHARED_ID:''},{TEACHER_ALLOWED_EMAILS:''}]){
    const invalid=fixture(env);assert.equal((await invalid.auth('/api/auth/config')).status,503);
    assert.equal((await invalid.verify('/api/me',{cookie:s.cookie})).headers.get('oai-authenticated-user-id'),null);
  }
});
for(const [style,expected] of Object.entries({'google-sub':'google:1234567890',sub:'1234567890',email:validEmail,'google-email':'google:'+validEmail})){
  test('supports configured '+style+' teacher ownership',async()=>{
    const f=fixture({TEACHER_ID_STYLE:style}),s=await f.session();
    assert.equal((await f.verify('/api/me',{cookie:s.cookie})).headers.get('oai-authenticated-user-id'),expected);
  });
}
test('approved two teachers share existing rooms, student credentials remain valid across key rotation, strangers denied',async t=>{
  const DB=await createMigratedD1(fileURLToPath(new URL('../drizzle/',import.meta.url)));
  t.after(()=>DB.close());
  const f=fixture({DB}), a=await f.session(),b=await f.session({sub:'2222222',email:sharedEmail,hd:'school.example'});
  async function api(path,opts={},fx=f){const req=await fx.verify(path,opts);const r=await handleApi(req,fx.env,bank,fx.options);return {status:r.status,data:await r.json()};}
  const body={requestId:randomUUID(),title:'Synthetic test classroom',classId:701,capacity:6,groupCount:2,rules:{reward:10,snowmobilePrice:30,jeepPrice:60}};
  const created=await api('/api/teacher/rooms',{method:'POST',body,cookie:a.cookie});
  assert.equal(created.status,201);
  const room=created.data.room;
  const list=await api('/api/teacher/rooms',{cookie:b.cookie});
  assert.equal(list.status,200);assert.equal(list.data.rooms[0].id,room.id);
  assert.equal((await api('/api/teacher/rooms')).status,401);
  const joined=await api('/api/rooms/'+room.code+'/join',{method:'POST',body:{requestId:randomUUID(),seat:1,character:1},headers:{'X-NA-Classroom-Version':'14'}});
  assert.ok([200,201].includes(joined.status));
  const rotated=fixture({DB,CLASSROOM_SECRET:'another-dedicated-student-key-test-only-2026'});
  const state=await api('/api/student/state',{headers:{Authorization:'Bearer '+joined.data.token,'X-NA-Classroom-Version':'14'}},rotated);
  assert.equal(state.status,200);
  const me=await api('/api/me',{cookie:b.cookie},rotated);assert.equal(me.data.teacher,true);
  const persisted=await DB.prepare('SELECT teacher_id FROM classroom_rooms WHERE id=?').bind(room.id).first();
  assert.equal(persisted.teacher_id,DEFAULT.TEACHER_SHARED_ID);
});

test('historical hashed allowlist is authoritative and authenticates original session only on its origin',async()=>{
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(validEmail));
  const hashes=Buffer.from(digest).toString('hex');
  const f=fixture({TEACHER_EMAIL_SHA256:hashes,TEACHER_ALLOWED_EMAILS:sharedEmail});
  const modern=await f.session();
  assert.equal((await f.verify('/api/me',{cookie:modern.cookie})).headers.get('oai-authenticated-user-id'),DEFAULT.TEACHER_SHARED_ID);
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(DEFAULT.CLASSROOM_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  async function old(email,exp=TIME+3600000){
    const body=btoa(JSON.stringify({email,exp}));
    const sig=Buffer.from(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode('teacher-v1:'+ORIGIN+':'+CLIENT+':'+body))).toString('base64');
    return '__Host-naTeacher='+body+'.'+sig;
  }
  const cookie=await old(validEmail);
  assert.equal((await f.verify('/api/me',{cookie})).headers.get('oai-authenticated-user-id'),DEFAULT.TEACHER_SHARED_ID);
  for(const opts of [{cookie:await old(sharedEmail)},{cookie:await old(validEmail,TIME-1)},{cookie,host:'https://other.example'},{cookie,method:'POST',origin:'https://other.example'},{cookie:cookie+'x'}])
    assert.equal((await f.verify('/api/me',opts)).headers.get('oai-authenticated-user-id'),null);
});

test('Workers native fetch uses global receiver, and service failure stays distinct from invalid credentials',async()=>{
  const original=globalThis.fetch;
  const f=fixture();
  try{
    const login=async()=>{
      const c=await f.challenge();
      return handleGoogleAuth(request('/api/auth/google',{method:'POST',cookie:c.cookie,body:{credential:await signed(c.nonce)}}),f.env,{now:f.options.now});
    };
    globalThis.fetch=async function(){throw Error('offline');};
    const down=await login();
    assert.equal(down.status,503);
    assert.equal((await down.json()).error.code,'google_keys_unavailable');
    globalThis.fetch=async function(){return new Response(null,{status:302,headers:{location:'https://other.example'}});};
    assert.equal((await login()).status,503);
    globalThis.fetch=async function(url,options){
      assert.equal(this,globalThis);assert.equal(options.redirect,'manual');
      assert.ok(options.signal instanceof AbortSignal);
      return fetcher(url);
    };
    assert.equal((await login()).status,200);
  }finally{globalThis.fetch=original;}
});
