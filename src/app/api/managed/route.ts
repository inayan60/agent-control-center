import { getRuntime } from '@/server/runtime/runtime';
import { apiResponse, readJson, validateMutation } from '@/server/security/http';
import { managedInput } from '@/server/managed/service';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export function GET() { return apiResponse(() => getRuntime().managed.snapshot); }
export function POST(request: Request) { return apiResponse(async () => { const owner = getRuntime(); validateMutation(request, owner.csrfToken); return owner.managed.handle(await readJson(request, managedInput, { limit: 32 * 1024 })); }); }
