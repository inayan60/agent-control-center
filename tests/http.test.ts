import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { allowedHost, apiResponse, readJson, validateMutation } from '../src/server/security/http';
const token = 'a'.repeat(64);
function request(headers: Record<string, string> = {}, body = '{}') {
  return new Request('http://127.0.0.1:3000/api/projects', { method: 'POST', headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', 'content-type': 'application/json', 'x-acc-csrf': token, ...headers }, body });
}
it('accepts only explicit loopback authorities with the configured port', () => {
  for (const host of ['127.0.0.1:3000', 'localhost:3000']) expect(allowedHost(host, '3000')).toBe(true);
  for (const host of ['evil.test:3000', '127.0.0.1.evil.test:3000', '0.0.0.0:3000', 'localhost:80', 'localhost', null]) expect(allowedHost(host, '3000')).toBe(false);
});
it('rejects rebinding, cross-site mutations, wrong content type and missing/malformed CSRF', () => {
  expect(() => validateMutation(request(), token)).not.toThrow();
  const variants: Record<string, string>[] = [{ host: 'evil.test:3000' }, { origin: 'https://evil.test' }, { 'sec-fetch-site': 'cross-site' }, { 'content-type': 'text/plain' }, { 'x-acc-csrf': '' }, { 'x-acc-csrf': 'b'.repeat(64) }, { 'x-acc-csrf': 'é'.repeat(64) }];
  for (const headers of variants) expect(() => validateMutation(request(headers), token)).toThrow();
});
it('limits actual streamed bytes, rejects unknown input and masks internal errors', async () => {
  await expect(readJson(request({}, JSON.stringify({ extra: 'unexpected' })), z.object({}).strict())).rejects.toThrow('invalid_request');
  await expect(readJson(request({}, JSON.stringify({ text: 'a'.repeat(17000) })), z.object({ text: z.string() }))).rejects.toThrow('body_too_large');
  await expect(readJson(request({}, 'not-json'), z.object({}))).rejects.toThrow('invalid_request');
  const response = await apiResponse(() => { throw new Error('PRIVATE_CANARY'); });
  expect(await response.text()).not.toContain('PRIVATE_CANARY');
  expect(response.status).toBe(503);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
});
it('rejects a timed-out stream even when the received prefix is valid JSON', async () => {
  vi.useFakeTimers();
  try {
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{}')); } });
    const incoming = new Request('http://127.0.0.1:3000/api/projects', { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
    const result = readJson(incoming, z.object({})).then(() => 'unexpected-success', error => error.code);
    await vi.advanceTimersByTimeAsync(5001);
    expect(await result).toBe('request_timeout');
  } finally { vi.useRealTimers(); }
});
