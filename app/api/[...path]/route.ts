import { env } from "cloudflare:workers";
import { handleApi } from "../../../server/classroom-service.mjs";
import bank from "../../../server/question-bank.json";
import { verifiedTeacherRequest } from "../../../server/cloudflare-identity.mjs";
export const dynamic = "force-dynamic";
export const GET = async (request: Request) => handleApi(await verifiedTeacherRequest(request, env), env, bank);
export const POST = GET;
