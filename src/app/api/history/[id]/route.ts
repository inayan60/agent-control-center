import { z } from 'zod';
import { getRuntime } from '@/server/runtime/runtime';
import { apiResponse } from '@/server/security/http';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export function GET(request:Request,{params}:{params:Promise<{id:string}>}){return apiResponse(async()=>{const {id}=await params;z.string().regex(/^[a-f0-9]{32}$/).parse(id);const query=new URL(request.url).searchParams,offset=z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(query.get('offset')||0),version=query.get('version')||undefined;if(version)z.string().regex(/^[a-f0-9]{64}$/).parse(version);return getRuntime().history.read(id,offset,version);});}
