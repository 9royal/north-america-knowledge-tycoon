import { handleApi } from '../../server/classroom-service.mjs';
import bank from '../../server/question-bank.json' with { type: 'json' };
import { handleGoogleAuth, verifiedGoogleTeacherRequest } from '../../server/google-identity.mjs';

export async function onRequest({ request, env }) {
  const auth = await handleGoogleAuth(request, env);
  if (auth) return auth;
  const verified = await verifiedGoogleTeacherRequest(request, env);
  return handleApi(verified, env, bank);
}
