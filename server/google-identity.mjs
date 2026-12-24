// Cloudflare Pages authentication. A Google ID token is verified server-side;
// only the explicitly allowed teacher accounts receive a short-lived app cookie.
// No Google credentials, bearer tokens, or session secrets are persisted in D1.
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const GOOGLE_JWKS = 'https://www.googleapis.com/oauth2/v3/certs';
const SESSION = '__Host-na_teacher_v2';
const LEGACY_SESSION = '__Host-naTeacher';
const LEGACY_NONCE = '__Host-naNonce';
const CHALLENGE = '__Host-na_google_nonce_v2';
const MAX_BODY = 16384;
const NONCE_SECONDS = 300;
const SESSION_SECONDS = 4 * 3600;
const ID_STYLES = new Set(['google-sub','sub','email','google-email','shared']);
let cache = { keys: [], expires: 0, fetched: 0 };
let cacheFlight;
export function allowedTeacherEmails(env) {
  return [...new Set(String(env?.TEACHER_ALLOWED_EMAILS || env?.RECESS_TEACHER_EMAIL || '').split(',').map(s=>s.trim().toLowerCase()).filter(s=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)))];
}
function config(env) {
  const clientId=typeof env?.GOOGLE_CLIENT_ID==='string'?env.GOOGLE_CLIENT_ID.trim():'';
  const secret=env?.TEACHER_SESSION_SECRET;
  const style=env?.TEACHER_ID_STYLE || 'google-sub';
  const emails=allowedTeacherEmails(env);
  const emailHashes=String(env?.TEACHER_EMAIL_SHA256||'').split(',').map(s=>s.trim().toLowerCase()).filter(s=>/^[a-f0-9]{64}$/.test(s));
  const sharedId=String(env?.TEACHER_SHARED_ID||'').trim();
  return /^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(clientId) && typeof secret==='string' && secret.length>=32 && secret!==env.CLASSROOM_SECRET && ID_STYLES.has(style) && (style!=='shared'||/^[A-Za-z0-9._:-]{1,256}$/.test(sharedId)) && (emails.length||emailHashes.length) ? {clientId,secret,style,sharedId,emails,emailHashes} : null;
}
function base64url(bytes) { return btoa(String.fromCharCode(...bytes)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_'); }
function unbase64url(part) {
  if (!/^[A-Za-z0-9_-]+$/.test(part) || part.length%4===1) throw Error('encoding');
  const bytes=Uint8Array.from(atob(part.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-part.length%4)%4)),c=>c.charCodeAt(0));
  if(base64url(bytes)!==part) throw Error('noncanonical');
  return bytes;
}
function payload(part){return JSON.parse(decoder.decode(unbase64url(part)));}
function cookie(request,name) {
  const vals=(request.headers.get('cookie')||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(name+'=')).map(s=>s.slice(name.length+1));
  return vals.length===1?vals[0]:'';
}
function cookieLine(name,value,age) { return `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`; }
const clean=(name)=>cookieLine(name,'',0);
const originOf=request=>new URL(request.url).origin;
function sameOriginPost(request){return request.method==='POST'&&request.headers.get('origin')===originOf(request)&&(!request.headers.get('sec-fetch-site')||request.headers.get('sec-fetch-site')==='same-origin');}
function randomToken(){return base64url(crypto.getRandomValues(new Uint8Array(32)));}
async function hmacKey(secret,usage){return crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,[usage]);}
async function seal(data,cfg){const part=base64url(encoder.encode(JSON.stringify(data)));const signature=await crypto.subtle.sign('HMAC',await hmacKey(cfg.secret,'sign'),encoder.encode(part));return part+'.'+base64url(new Uint8Array(signature));}
async function unseal(token,cfg,purpose,origin,now) {
  try {
    if (typeof token!=='string'||token.length>4096) return null;
    const parts=token.split('.');if(parts.length!==2)return null;
    const key=await hmacKey(cfg.secret,'verify');
    if(!await crypto.subtle.verify('HMAC',key,unbase64url(parts[1]),encoder.encode(parts[0])))return null;
    const value=payload(parts[0]);
    return value.purpose===purpose&&value.origin===origin&&Number.isSafeInteger(value.exp)&&value.exp>now?value:null;
  }catch{return null;}
}
function json(data,status=200,cookies=[]){const headers=new Headers({'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'});for(const c of cookies)headers.append('set-cookie',c);return new Response(JSON.stringify(data),{status,headers});}
function err(status,code,message,cookies=[]){return json({ok:false,error:{code,message}},status,cookies);}
async function boundedJson(request){
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))throw Error('content_type');
  if(Number(request.headers.get('content-length')||0)>MAX_BODY)throw Error('size');
  const reader=request.body?.getReader();if(!reader)throw Error('body');
  const data=new Uint8Array(MAX_BODY);let len=0;
  try {while(true){const {value,done}=await reader.read();if(done)break;if(len+value.length>MAX_BODY){await reader.cancel();throw Error('size');}data.set(value,len);len+=value.length;}}
  finally {reader.releaseLock();}
  return JSON.parse(decoder.decode(data.subarray(0,len)));
}
async function isAllowed(email,cfg){
  if(typeof email!=='string'||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return false;
  email=email.toLowerCase();
  // A configured hash list takes precedence over any raw legacy allowlist.
  if(cfg.emailHashes?.length){
    const digest=await crypto.subtle.digest('SHA-256',encoder.encode(email));
    const hex=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
    return cfg.emailHashes.includes(hex);
  }
  return cfg.emails.includes(email);
}
async function validEmail(claim,cfg){
  if(claim.email_verified!==true||typeof claim.email!=='string')return false;
  const email=claim.email.toLowerCase();
  if(!await isAllowed(email,cfg))return false;
  // For a non-Gmail address Google is authoritative only for a hosted account.
  const domain=email.split('@')[1];
  return domain==='gmail.com'||domain==='googlemail.com'||claim.hd===domain;
}
async function googleKeys(kid,fetcher,now) {
  // Cache only real Google JWKS, not arbitrary JWK URLs embedded in a token.
  if(fetcher!==globalThis.fetch){const r=await fetcher(GOOGLE_JWKS);if(!r.ok)throw Error('keys');return (await r.json()).keys;}
  if(cache.expires>now && (cache.keys.some(k=>k.kid===kid)||now-cache.fetched<30))return cache.keys;
  if(!cacheFlight)cacheFlight=(async()=>{
    // Manual mode also works on older Workers compatibility dates. Reject 3xx below.
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),8000);
    let r;
    try{r=await globalThis.fetch(GOOGLE_JWKS,{redirect:'manual',signal:controller.signal});}
    finally{clearTimeout(timer);}
    if(!r.ok)throw Error('keys');
    const j=await r.json();if(!Array.isArray(j.keys)||j.keys.length>32)throw Error('keys');
    const maxAge=Number((r.headers.get('cache-control')||'').match(/max-age=(\d+)/i)?.[1]||300);
    cache={keys:j.keys,expires:now+Math.max(30,Math.min(21600,maxAge)),fetched:now};
    return cache.keys;
  })().finally(()=>{cacheFlight=null;});
  return cacheFlight;
}
export async function verifyGoogleIdToken(token,cfg,nonce,now,fetcher=globalThis.fetch){
  if(typeof token!=='string'||token.length>MAX_BODY||!nonce)throw Error('token');
  const parts=token.split('.');if(parts.length!==3)throw Error('token');
  const head=payload(parts[0]),claim=payload(parts[1]);
  if(claim.nonce!==nonce)throw Error('challenge');
  if(head.alg!=='RS256'||typeof head.kid!=='string'||! /^[A-Za-z0-9._-]{1,128}$/.test(head.kid)||
    !['accounts.google.com','https://accounts.google.com'].includes(claim.iss)||claim.aud!==cfg.clientId||
    (claim.azp!=null&&claim.azp!==cfg.clientId)||!Number.isSafeInteger(claim.exp)||claim.exp<=now||
    !Number.isSafeInteger(claim.iat)||claim.iat>now+60||claim.iat<now-3600||
    (claim.nbf!=null&&(!Number.isSafeInteger(claim.nbf)||claim.nbf>now+60))||
    typeof claim.sub!=='string'||! /^[A-Za-z0-9._-]{1,128}$/.test(claim.sub)||
    !await validEmail(claim,cfg))throw Error('claims');
  const keys=await googleKeys(head.kid,fetcher,now).catch(()=>{throw Error('keys');});
  const jwk=keys?.find(k=>k.kid===head.kid&&k.kty==='RSA'&&(!k.alg||k.alg==='RS256')&&(!k.use||k.use==='sig'));
  if(!jwk)throw Error('key');
  const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
  if(!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,unbase64url(parts[2]),encoder.encode(parts[0]+'.'+parts[1])))throw Error('signature');
  return {sub:claim.sub,email:claim.email.toLowerCase()};
}
function teacherId(identity,cfg){
  const {style,sharedId}=cfg;
  if(style==='shared')return sharedId;
  if(style==='sub')return identity.sub;
  if(style==='email')return identity.email;
  if(style==='google-email')return 'google:'+identity.email;
  return 'google:'+identity.sub;
}
export async function handleGoogleAuth(request,env,options={}){
  const url=new URL(request.url), path=url.pathname.replace(/\/+$/,'');
  if(!path.startsWith('/api/auth/'))return null;
  const cfg=config(env),now=Math.floor((options.now?.()??Date.now())/1000);
  if(!cfg)return err(503,'teacher_configuration','教師登入尚未完成設定。');
  if(path==='/api/auth/config'&&request.method==='GET'){
    const site=request.headers.get('sec-fetch-site');
    if(site&&site!=='same-origin'&&site!=='none')return err(403,'origin_forbidden','登入來源不符。');
    const nonce=randomToken(),sealed=await seal({purpose:'challenge',origin:url.origin,nonce,exp:now+NONCE_SECONDS},cfg);
    return json({ok:true,clientId:cfg.clientId,nonce},200,[cookieLine(CHALLENGE,sealed,NONCE_SECONDS)]);
  }
  if(!sameOriginPost(request))return err(403,'origin_forbidden','登入來源不符。');
  if(path==='/api/auth/logout')return json({ok:true},200,[clean(SESSION),clean(CHALLENGE),clean(LEGACY_SESSION),clean(LEGACY_NONCE)]);
  if(path!=='/api/auth/google')return err(404,'not_found','找不到登入操作。');
  try{
    const challenge=await unseal(cookie(request,CHALLENGE),cfg,'challenge',url.origin,now);
    if(!challenge||typeof challenge.nonce!=='string')throw Error('challenge');
    const body=await boundedJson(request);
    const id=await verifyGoogleIdToken(body?.credential,cfg,challenge.nonce,now,options.fetcher);
    const session=await seal({purpose:'session',origin:url.origin,sub:id.sub,email:id.email,style:cfg.style,sharedId:cfg.sharedId,exp:now+SESSION_SECONDS},cfg);
    return json({ok:true},200,[cookieLine(SESSION,session,SESSION_SECONDS),clean(CHALLENGE)]);
  }catch(error){
    if(error.message==='challenge')return err(401,'login_expired','此頁的登入驗證已過期或已在其他分頁更新，請點選「重新載入登入」。',[clean(CHALLENGE)]);
    if(error.message==='keys')return err(503,'google_keys_unavailable','暫時無法取得 Google 驗證公鑰，請稍後重新登入。',[clean(CHALLENGE)]);
    return err(401,'google_login_failed','Google 身分驗證失敗，或此帳號沒有教師權限。請重新登入。',[clean(CHALLENGE)]);}
}
// Accept a still-valid v0.15.2 cookie signed by the original D1 key, on its
// original host, for a currently authorized teacher. No token exchange needed.
async function legacySession(request,env,cfg,now){
  try{
    if(cfg.style!=='shared'||typeof env.CLASSROOM_SECRET!=='string')return null;
    const token=cookie(request,LEGACY_SESSION);
    if(!token||token.length>4096)return null;
    const parts=token.split('.');
    if(parts.length!==2||!parts.every(p=>/^[A-Za-z0-9+/]+={0,2}$/.test(p)))return null;
    const [body,sig]=parts;
    const signature=Uint8Array.from(atob(sig),c=>c.charCodeAt(0));
    if(!await crypto.subtle.verify('HMAC',await hmacKey(env.CLASSROOM_SECRET,'verify'),signature,
      encoder.encode('teacher-v1:'+originOf(request)+':'+cfg.clientId+':'+body)))return null;
    const value=JSON.parse(atob(body));
    if(!Number.isSafeInteger(value.exp)||value.exp<=now*1000||value.exp>(now+SESSION_SECONDS+60)*1000||!await isAllowed(value.email,cfg))return null;
    return {email:value.email.toLowerCase()};
  }catch{return null;}
}
export async function verifiedGoogleTeacherRequest(request,env,options={}){
  const headers=new Headers(request.headers);
  // Remove every visitor-supplied platform identity header, even for student routes.
  headers.delete('oai-authenticated-user-id');headers.delete('oai-authenticated-user-email');headers.delete('cf-access-jwt-assertion');
  const cfg=config(env),now=Math.floor((options.now?.()??Date.now())/1000);
  // Teacher cookie is used only on same-origin non-mutating requests or strictly
  // same-origin POSTs. Reject cross-origin teacher actions before applying identity.
  if(cfg&&(request.method==='GET'||sameOriginPost(request))){
    const value=await unseal(cookie(request,SESSION),cfg,'session',originOf(request),now);
    if(value&&value.style===cfg.style&&value.sharedId===cfg.sharedId&&typeof value.sub==='string'&&typeof value.email==='string'&&await isAllowed(value.email,cfg)){
      headers.set('oai-authenticated-user-id',teacherId(value,cfg));
      headers.set('oai-authenticated-user-email',value.email);
    }else {
      const legacy=await legacySession(request,env,cfg,now);
      if(legacy){
        headers.set('oai-authenticated-user-id',cfg.sharedId);
        headers.set('oai-authenticated-user-email',legacy.email);
      }
    }
  }
  return new Request(request,{headers});
}
