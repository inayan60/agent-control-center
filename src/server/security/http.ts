import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../errors';

export function allowedHost(host: string | null, port = process.env.ACC_PORT || '3000') {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}
export function validateMutation(request: Request, token: string) {
  const host = request.headers.get('host');
  if (!allowedHost(host)) throw new AppError('host_denied', 403);
  if (request.headers.get('origin') !== `http://${host}` || request.headers.get('sec-fetch-site') === 'cross-site') throw new AppError('origin_denied', 403);
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new AppError('json_required', 415);
  const csrf = request.headers.get('x-acc-csrf') || '';
  if (!/^[a-f0-9]{64}$/.test(csrf) || !timingSafeEqual(Buffer.from(csrf), Buffer.from(token))) throw new AppError('csrf_denied', 403);
}
export async function readJson<T>(request: Request, schema: z.ZodType<T>, options:{limit?:number;timeoutMs?:number}={}): Promise<T> {
  const limit = options.limit??16 * 1024;
  const length = request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > limit)) throw new AppError('body_too_large', 413);
  if (!request.body) throw new AppError('body_required');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; void reader.cancel(); }, options.timeoutMs??5000);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (timedOut) throw new AppError('request_timeout', 408);
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new AppError('body_too_large', 413); }
      chunks.push(value);
    }
    try { return schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
    catch { throw new AppError('invalid_request'); }
  } finally { clearTimeout(timer); reader.releaseLock(); }
}
export async function apiResponse(action: () => unknown | Promise<unknown>) {
  try { return Response.json(await action(), { headers: { 'Cache-Control': 'no-store' } }); }
  catch (error) {
    const known = error instanceof AppError;
    return Response.json({ error: known ? error.code : 'service_unavailable' }, { status: known ? error.status : 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
