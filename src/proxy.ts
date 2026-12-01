import { NextRequest, NextResponse } from 'next/server';
import { allowedHost } from './server/security/http';

export function proxy(request: NextRequest) {
  if (!allowedHost(request.headers.get('host'))) return NextResponse.json({ error: 'host_denied' }, { status: 403 });
  if (request.headers.get('origin') && request.headers.get('origin') !== `http://${request.headers.get('host')}`) return NextResponse.json({ error: 'origin_denied' }, { status: 403 });
  if (request.headers.get('sec-fetch-site') === 'cross-site') return NextResponse.json({ error: 'cross_site_denied' }, { status: 403 });
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && process.env.ACC_ENABLE_MUTATIONS !== '1') return NextResponse.json({ error: 'publication_read_only' }, { status: 403 });
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const development = process.env.NODE_ENV === 'development';
  const csp = `default-src 'self'; script-src 'self' 'nonce-${nonce}'${development ? " 'unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'${development ? ' ws://127.0.0.1:* ws://localhost:*' : ''}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'`;
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', csp);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
