import { getRuntime } from '@/server/runtime/runtime';
import { apiResponse } from '@/server/security/http';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export function GET(request: Request) {
  const query=new URL(request.url).searchParams;
  const projectId = query.get('project') || undefined;
  return apiResponse(async () => {const owner=getRuntime();await owner.ensureMetadata(projectId,query.get('rescan')==='1');return owner.configuration.scan(projectId,query.get('rescan')==='1');});
}
