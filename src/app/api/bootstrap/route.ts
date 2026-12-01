import { getRuntime } from '@/server/runtime/runtime';
import { apiResponse } from '@/server/security/http';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export function GET() {
  return apiResponse(() => {
    const owner = getRuntime();
    return { csrfToken: owner.csrfToken, platform: owner.platform, instance: owner.instance, projects: owner.store.listProjects(owner.instance.id), phase: 4 };
  });
}
