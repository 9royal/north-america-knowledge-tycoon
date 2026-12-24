import test from 'node:test';
import assert from 'node:assert/strict';
import { verifiedTeacherRequest } from '../server/cloudflare-identity.mjs';
const env = { ACCESS_TEAM_DOMAIN: 'https://my-school.cloudflareaccess.com', ACCESS_AUD: 'teacher-app' };
const url = 'https://example.workers.dev/api/teacher/rooms';
const b64 = v => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
test('visitor-provided identity is removed', async () => {
 const r = await verifiedTeacherRequest(new Request(url,{headers:{'oai-authenticated-user-id':'admin','oai-authenticated-user-email':'teacher@example.test'}}),env);
 assert.equal(r.headers.get('oai-authenticated-user-id'),null);
 assert.equal(r.headers.get('oai-authenticated-user-email'),null);
});
test('verified Access JWT supplies identity; wrong audience fails closed', async () => {
 const keys = await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
 const pub = {...await crypto.subtle.exportKey('jwk',keys.publicKey),kid:'test',alg:'RS256'};
 const head = b64({alg:'RS256',kid:'test'});
 const make = async aud => { const body=b64({iss:env.ACCESS_TEAM_DOMAIN,aud,sub:'teacher-id',email:'Teacher@Example.test',exp:Math.floor(Date.now()/1000)+300});const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keys.privateKey,new TextEncoder().encode(head+'.'+body));return [head,body,Buffer.from(sig).toString('base64url')].join('.'); };
 const fetcher=async () => new Response(JSON.stringify({keys:[pub]}));
 const good=await verifiedTeacherRequest(new Request(url,{headers:{'cf-access-jwt-assertion':await make(env.ACCESS_AUD)}}),env,fetcher);
 assert.equal(good.headers.get('oai-authenticated-user-id'),'cf:teacher-id');
 assert.equal(good.headers.get('oai-authenticated-user-email'),'teacher@example.test');
 const bad=await verifiedTeacherRequest(new Request(url,{headers:{'cf-access-jwt-assertion':await make('other')}}),env,fetcher);
 assert.equal(bad.headers.get('oai-authenticated-user-id'),null);
});
test('Pages API entry rejects forged teacher identity with a D1 binding',async()=>{
 const {onRequest}=await import('../functions/api/[[path]].js');
 const headers={'oai-authenticated-user-id':'admin','oai-authenticated-user-email':'teacher@example.test'};
 const {SQLiteD1}=await import('./helpers/sqlite-d1.mjs');
 const db=new SQLiteD1();
 const context={env:{...env,DB:db,ALLOW_EMPTY_DB_INIT:'true'},request:new Request(url,{headers})};
 assert.equal((await onRequest(context)).status,401);
 context.request=new Request(new URL('/api/me',url),{headers});
 assert.equal((await (await onRequest(context)).json()).authenticated,false);
 db.close();
});
