import { z } from 'zod';
import { AppError } from '@/server/errors';
import { getRuntime } from '@/server/runtime/runtime';
import { apiResponse, readJson, validateMutation } from '@/server/security/http';
export const runtime = 'nodejs';
type Context = { params: Promise<{ id: string }> };
async function mutate(request: Request, context: Context, remove: boolean) {
  return apiResponse(async () => {
    const owner = getRuntime();
    validateMutation(request, owner.csrfToken);
    const { id } = await context.params;
    if (!z.uuid().safeParse(id).success) throw new AppError('invalid_project_id');
    if (remove) { await readJson(request, z.object({}).strict()); owner.store.removeProject(owner.instance.id, id); }
    else { const { name } = await readJson(request, z.object({ name: z.string().trim().min(1).max(80) }).strict()); owner.store.renameProject(owner.instance.id, id, name); }
    return { success: true };
  });
}
export const PATCH = (request: Request, context: Context) => mutate(request, context, false);
export const DELETE = (request: Request, context: Context) => mutate(request, context, true);
