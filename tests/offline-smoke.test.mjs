import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const normalDirectory = path.resolve('.demo-data');
async function childDirectories(directory) {
  try { return (await fs.readdir(directory, { withFileTypes: true })).filter(item => item.isDirectory()).map(item => item.name).sort(); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

test('offline smoke cleans isolated temporary storage and leaves normal demo startup usable', { timeout: 90000 }, async () => {
  const beforeNormal = await childDirectories(normalDirectory);
  const beforeTemporary = (await childDirectories(os.tmpdir())).filter(name => name.startsWith('acc-offline-smoke-'));
  const env = { ...process.env, ACC_ENABLE_RUNTIME: '0', ACC_ENABLE_MUTATIONS: '0', ACC_TESTING: '0', NEXT_TELEMETRY_DISABLED: '1' };
  for (const key of ['ACC_DATA_DIR', 'CLAUDE_CONFIG_DIR', 'ACC_CLAUDE_EXECUTABLE', 'ACC_MANAGED_DIR', 'ACC_FAKE_CLAUDE', 'ACC_FAKE_CODEX', 'ACC_FAKE_CODEX_ROOT']) delete env[key];
  const smoke = spawnSync(process.execPath, ['scripts/offline-smoke.mjs'], { shell: false, windowsHide: true, encoding: 'utf8', env, timeout: 60000 });
  assert.equal(smoke.status, 0, smoke.stderr);
  assert.ok(smoke.stdout.includes('"storage":"temporary-cleaned"'));
  assert.deepEqual(await childDirectories(normalDirectory), beforeNormal, 'Smoke must not add a directory below normal app storage');
  assert.deepEqual((await childDirectories(os.tmpdir())).filter(name => name.startsWith('acc-offline-smoke-')), beforeTemporary, 'Smoke must remove its own temporary directory');

  // Intentionally omit ACC_DATA_DIR: exercise the normal default storage boundary.
  const port = '3348';
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'start', '-H', '127.0.0.1', '-p', port], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, ACC_PORT: port } });
  const exited = once(child, 'exit');
  let diagnostics = '';
  child.stdout.on('data', chunk => { diagnostics += chunk; });
  child.stderr.on('data', chunk => { diagnostics += chunk; });
  try {
    let response;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (child.exitCode !== null) assert.fail('Owned default demo server exited before readiness');
      try { response = await fetch(`${base}/api/bootstrap`); } catch { /* Startup only. */ }
      if (response?.ok) break;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.equal(response?.status, 200, diagnostics.slice(-2000));
    const bootstrap = await response.json();
    assert.equal(path.resolve(bootstrap.instance.canonicalPath).toLowerCase(), path.resolve('demo/claude').toLowerCase());
    assert.equal((await fetch(base)).status, 200);
    assert.deepEqual(await childDirectories(normalDirectory), beforeNormal);
  } finally {
    if (child.exitCode === null) child.kill();
    await exited;
  }
});
