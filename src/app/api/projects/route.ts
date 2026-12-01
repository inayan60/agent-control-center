import { z } from 'zod';
import { getRuntime } from '@/server/runtime/runtime';
import { apiResponse, readJson, validateMutation } from '@/server/security/http';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const schema = z.object({ name: z.string().trim().min(1).max(80), directory: z.string().min(1).max(4096) }).strict();
export function POST(request: Request) {
  return apiResponse(async () => {
    const owner = getRuntime();
    validateMutation(request, owner.csrfToken);
    const input = await readJson(request, schema);
    return owner.store.addProject(owner.instance.id, input.name, input.directory);
  });
}
