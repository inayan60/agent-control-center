import { afterEach, expect, it, vi } from 'vitest';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { proxy } from '../src/proxy';
import { dataDirectory, instanceDirectory } from '../src/server/platform/environment';
import { resolveLauncher } from '../src/server/claude/client';

afterEach(() => vi.unstubAllEnvs());
it('ignores inherited real runtime selectors without opt-in and never discovers PATH', () => {
  vi.stubEnv('ACC_TESTING', '0');
  vi.stubEnv('ACC_ENABLE_RUNTIME', '0');
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.resolve('unselected-fixture'));
  vi.stubEnv('ACC_CLAUDE_EXECUTABLE', process.execPath);
  vi.stubEnv('ACC_DATA_DIR', '');
  expect(instanceDirectory()).toBe(path.resolve('demo/claude'));
  expect(dataDirectory()).toBe(path.resolve('.demo-data'));
  expect(resolveLauncher()).toBeNull();
});
it('rejects all mutation entrypoints by default before route dispatch', async () => {
  vi.stubEnv('ACC_ENABLE_MUTATIONS', '0');
  for (const pathname of ['/api/projects', '/api/changes', '/api/managed', '/api/hooks']) {
    const response = proxy(new NextRequest(`http://127.0.0.1:3000${pathname}`, {method:'POST', headers:{host:'127.0.0.1:3000',origin:'http://127.0.0.1:3000'}}));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({error:'publication_read_only'});
  }
});
