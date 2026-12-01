import { z } from 'zod';
import { getRuntime } from '@/server/runtime/runtime';
import { apiResponse,readJson,validateMutation } from '@/server/security/http';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const filter=z.object({projectId:z.string().uuid().optional(),query:z.string().max(256).optional(),content:z.boolean().optional(),after:z.coerce.number().finite().nonnegative().optional(),before:z.coerce.number().finite().nonnegative().optional(),offset:z.coerce.number().int().min(0).max(100000).optional()});
export function GET(request:Request){return apiResponse(async()=>{const params=new URL(request.url).searchParams;const input=filter.parse({projectId:params.get('project')||undefined,query:params.get('q')||undefined,content:params.get('content')==='1',after:params.get('after')||undefined,before:params.get('before')||undefined,offset:params.get('offset')||undefined});const history=getRuntime().history;await history.refresh(params.get('refresh')==='1');return history.list(input);});}
export function POST(request:Request){return apiResponse(async()=>{const owner=getRuntime();validateMutation(request,owner.csrfToken);const input=await readJson(request,z.object({action:z.enum(['enable-fts','disable-fts','clear','rebuild','cleanup']),confirmed:z.literal(true),retentionDays:z.number().int().min(1).max(3650).optional()}).strict());return owner.history.maintain(input.action,input.retentionDays);});}
