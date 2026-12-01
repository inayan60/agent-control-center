import { z } from 'zod';
import { getRuntime } from '@/server/runtime/runtime';
import { changeSchema } from '@/server/configuration/changes';
import { apiResponse, readJson, validateMutation } from '@/server/security/http';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export function POST(request:Request) {
  return apiResponse(async()=>{const owner=getRuntime();validateMutation(request,owner.csrfToken);return owner.changes.propose(await readJson(request,changeSchema));});
}
export function PUT(request:Request) {
  return apiResponse(async()=>{const owner=getRuntime();validateMutation(request,owner.csrfToken);const input=await readJson(request,z.object({token:z.string().uuid(),confirmed:z.literal(true)}).strict());return owner.changes.confirm(input.token,input.confirmed);});
}
export function GET(request:Request) {
  return apiResponse(()=>{const owner=getRuntime(),id=z.string().uuid().parse(new URL(request.url).searchParams.get('project'));return owner.changes.assignments(id);});
}
