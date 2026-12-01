import { expect, it, vi } from 'vitest';
import { snapshotStream } from '../src/server/runtime/snapshot-stream';
it('coalesces a slow reader to the final snapshot and releases the subscription', async () => {
  let publish: (value: { state: string }) => void = () => {}; const unsubscribe = vi.fn();
  const stream = snapshotStream(new AbortController().signal, listener => { publish = listener; listener({ state: 'idle' }); return unsubscribe; });
  publish({ state: 'running' }); publish({ state: 'completed' });
  const reader = stream.getReader(), decoder = new TextDecoder();
  expect(decoder.decode((await reader.read()).value)).toContain('idle');
  expect(decoder.decode((await reader.read()).value)).toContain('completed');
  await reader.cancel(); expect(unsubscribe).toHaveBeenCalledOnce();
});
it('cleans up immediately when subscribed with an already aborted request', async () => {
  const controller = new AbortController(); controller.abort(); const unsubscribe = vi.fn();
  const reader = snapshotStream(controller.signal, listener => { listener({ state: 'idle' }); return unsubscribe; }).getReader();
  await reader.read(); expect((await reader.read()).done).toBe(true); expect(unsubscribe).toHaveBeenCalledOnce();
});
