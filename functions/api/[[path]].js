import { handleApi } from '../../server/classroom-service.mjs';
import bank from '../../server/question-bank.json' with { type: 'json' };
import { verifiedTeacherRequest } from '../../server/cloudflare-identity.mjs';

export async function onRequest({ request, env }) {
  const verified = await verifiedTeacherRequest(request, env);
  return handleApi(verified, env, bank);
}
