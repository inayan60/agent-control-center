/** One latest pending snapshot per slow subscriber; final states are never dropped. */
export function snapshotStream<T>(signal: AbortSignal, subscribe: (listener: (value: T) => void) => () => void) {
  const encoder = new TextEncoder();
  let cleanup = () => {};
  let drain = () => {};
  return new ReadableStream<Uint8Array>({ start(controller) {
    let closed = false, latest: string | null = null;
    drain = () => { if (!closed && latest !== null && (controller.desiredSize ?? 1) > 0) { const frame = latest; latest = null; try { controller.enqueue(encoder.encode(frame)); } catch { cleanup(); } } };
    const unsubscribe = subscribe(value => { latest = `event: snapshot\ndata: ${JSON.stringify(value)}\n\n`; drain(); });
    const timer = setInterval(() => { drain(); if (!closed && latest === null && (controller.desiredSize ?? 1) > 0) try { controller.enqueue(encoder.encode(': heartbeat\n\n')); } catch { cleanup(); } }, 10000);
    cleanup = () => { if (closed) return; closed = true; latest = null; unsubscribe(); clearInterval(timer); signal.removeEventListener('abort', cleanup); try { controller.close(); } catch {} };
    signal.addEventListener('abort', cleanup, { once: true }); if (signal.aborted) cleanup();
  }, pull() { drain(); }, cancel() { cleanup(); } });
}
