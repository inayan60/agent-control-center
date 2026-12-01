import { getRuntime } from '@/server/runtime/runtime';
import { apiResponse,readJson,validateMutation } from '@/server/security/http';
import { liveInput } from '@/server/live/control';
import { AppError } from '@/server/errors';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export function GET(){return apiResponse(()=>getRuntime().poller.snapshot);}
export function POST(request:Request){return apiResponse(async()=>{const owner=getRuntime();validateMutation(request,owner.csrfToken);await readJson(request,liveInput);throw new AppError('external_session_observation_only',403);});}
