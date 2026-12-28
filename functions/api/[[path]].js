import { handleApi } from '../../server/classroom-service.mjs';
import bank from '../../server/question-bank.json' with { type: 'json' };
import { handleGoogleAuth, verifiedGoogleTeacherRequest } from '../../server/google-identity.mjs';
import { databaseSettings } from '../../server/database-settings.mjs';

export async function onRequest({ request, env, waitUntil }) {
  try {
    const metrics={reads:0,writes:0,settings:0};
    const settings=await databaseSettings(env,metrics);
    // The historical room owner is shared by the two authorized teachers.
    const config={...env,...settings,TEACHER_ID_STYLE:'shared',TEACHER_SHARED_ID:'na-shared-teachers-v1'};
    const auth=await handleGoogleAuth(request,config);
    if(auth)return auth;
    const verified=await verifiedGoogleTeacherRequest(request,config);
    const student=new URL(request.url).pathname.startsWith('/api/student/');
    // Count actual classroom statements including retries, without logging data.
    const DB=student ? {prepare(sql){
      if(sql.startsWith('SELECT'))metrics.reads++;else metrics.writes++;
      return env.DB.prepare(sql);
    }} : env.DB;
    const response=await handleApi(verified,{DB,CLASSROOM_SECRET:settings.CLASSROOM_SECRET,
      turnCache:waitUntil && globalThis.caches?.default, waitUntil,
      RECESS_TEACHER_EMAIL:verified.headers.get('oai-authenticated-user-email')||'disabled'},bank);
    if(student)response.headers.set('X-NA-Queries',[metrics.reads,metrics.writes,metrics.settings].join(','));
    return response;
  }catch{
    return Response.json({ok:false,message:'同步服務暫時無法使用。'},{status:503,headers:{'cache-control':'no-store'}});
  }
}
