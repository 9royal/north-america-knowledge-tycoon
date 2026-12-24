import { handleApi } from '../../server/classroom-service.mjs';
import bank from '../../server/question-bank.json' with { type: 'json' };
import { handleGoogleAuth, verifiedGoogleTeacherRequest } from '../../server/google-identity.mjs';
import { databaseSettings } from '../../server/database-settings.mjs';

export async function onRequest({ request, env }) {
  try {
    const settings=await databaseSettings(env);
    // The historical room owner is shared by the two authorized teachers.
    const config={...env,...settings,TEACHER_ID_STYLE:'shared',TEACHER_SHARED_ID:'na-shared-teachers-v1'};
    const auth=await handleGoogleAuth(request,config);
    if(auth)return auth;
    const verified=await verifiedGoogleTeacherRequest(request,config);
    return await handleApi(verified,{DB:env.DB,CLASSROOM_SECRET:settings.CLASSROOM_SECRET,
      RECESS_TEACHER_EMAIL:verified.headers.get('oai-authenticated-user-email')||'disabled'},bank);
  }catch{
    return Response.json({ok:false,message:'同步服務暫時無法使用。'},{status:503,headers:{'cache-control':'no-store'}});
  }
}
