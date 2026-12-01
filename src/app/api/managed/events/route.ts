import { getRuntime } from '@/server/runtime/runtime';
import { snapshotStream } from '@/server/runtime/snapshot-stream';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export function GET(request: Request) {
  const service = getRuntime().managed;
  const stream = snapshotStream(request.signal, listener => service.subscribe(listener));
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive' } });
}
