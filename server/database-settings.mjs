// Retain the original deployment's D1 signing key. Never return or log it.
// Only explicit development/empty-database initialization may create a key.
import schema from './schema.json' with { type: 'json' };
const configs=new WeakMap();
async function setup(db,allowInit,metrics){
  if(metrics)metrics.settings++;
  const exists=await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='na_settings'").first();
  if(!exists){
    if(!allowInit)throw Error('Missing settings');
    const busy=await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'").first();
    if(busy)throw Error('Expected new database');
    await db.batch(schema.map(q=>db.prepare(q)));
  }
  if(metrics)metrics.settings++;
  const row=await db.prepare('SELECT secret FROM na_settings WHERE id=1').first();
  const secret=row?.secret;
  if(typeof secret!=='string'||secret.length<32)throw Error('Invalid settings');
  const encoder=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const derived=await crypto.subtle.sign('HMAC',key,encoder.encode('na-teacher-session-key-v2'));
  return {CLASSROOM_SECRET:secret,TEACHER_SESSION_SECRET:Array.from(new Uint8Array(derived),b=>b.toString(16).padStart(2,'0')).join('')};
}
export async function databaseSettings(env,metrics){
  const db=env.DB;
  if(!db)throw Error('Missing DB');
  if(!configs.has(db))configs.set(db,setup(db,env.ALLOW_EMPTY_DB_INIT==='true',metrics));
  try{return await configs.get(db);}
  catch(error){configs.delete(db);throw error;}
}
