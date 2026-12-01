import { z } from 'zod';
import { getRuntime } from '@/server/runtime/runtime';
import { apiResponse,readJson,validateMutation } from '@/server/security/http';
import { observationInput } from '@/server/observation/service';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export function GET(request:Request){return apiResponse(()=>{const query=new URL(request.url).searchParams,session=query.get('session')||undefined,project=query.get('project')||undefined;if(session)z.string().max(256).parse(session);if(project)z.string().uuid().parse(project);return getRuntime().observation.status(session,project);});}
export function POST(request:Request){return apiResponse(async()=>{const owner=getRuntime();validateMutation(request,owner.csrfToken);const input=await readJson(request,observationInput);if(input.intent==='prepare')await owner.ensureMetadata(input.projectId);return owner.observation.handle(input);});}
