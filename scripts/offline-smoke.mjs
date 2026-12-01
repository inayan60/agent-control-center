import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
const require = createRequire(import.meta.url);
const port = '3347';
const base = `http://127.0.0.1:${port}`;
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'acc-offline-smoke-'));
const env = { ...process.env, ACC_PORT: port, ACC_DATA_DIR: directory, ACC_ENABLE_RUNTIME: '0', ACC_ENABLE_MUTATIONS: '0', ACC_TESTING: '0', NEXT_TELEMETRY_DISABLED: '1' };
for (const key of ['CLAUDE_CONFIG_DIR', 'ACC_CLAUDE_EXECUTABLE', 'ACC_MANAGED_DIR', 'ACC_FAKE_CLAUDE', 'ACC_FAKE_CODEX', 'ACC_FAKE_CODEX_ROOT']) delete env[key];
const child = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'start', '-H', '127.0.0.1', '-p', port], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env });
let diagnostics = '';
child.stdout.on('data', value => { diagnostics += value; });
child.stderr.on('data', value => { diagnostics += value; });
const exited = once(child, 'exit');
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error('Owned demo server exited before readiness');
    try { ready = (await fetch(`${base}/api/bootstrap`)).ok; } catch { /* Startup only. */ }
    if (ready) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.ok(ready, 'Loopback server did not start');
  const html = await (await fetch(base)).text();
  assert.ok(html.includes('Laboratory edition'));
  const boot = await (await fetch(`${base}/api/bootstrap`)).json();
  assert.equal(path.resolve(boot.instance.canonicalPath).toLowerCase(), path.resolve('demo/claude').toLowerCase());
  assert.deepEqual(boot.projects, []);
  const config = await (await fetch(`${base}/api/configuration`)).json();
  assert.ok(config.agents.some(item => item.name === 'demo-reviewer'));
  const managed = await (await fetch(`${base}/api/managed`)).json();
  assert.equal(managed.capability, 'blocked');
  for (const endpoint of ['/api/projects', '/api/changes', '/api/managed', '/api/hooks']) {
    const response = await fetch(base + endpoint, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, 'publication_read_only');
  }
  const denied = await fetch(`${base}/api/bootstrap`, { headers: { Origin: 'https://example.invalid' } });
  assert.equal(denied.status, 403);
  console.log(JSON.stringify({ server: 'loopback', page: 'PASS', demoDefinition: 'PASS', mutations: 'DENIED', managedExecution: 'BLOCKED', origin: 'DENIED' }));
} catch (error) {
  console.error('Offline smoke failed. Only the synthetic demo server was started.');
  console.error(diagnostics.slice(-2000));
  throw error;
} finally {
  if (child.exitCode === null) child.kill();
  await exited;
  await fs.rm(directory, { recursive: true, force: true });
  console.log(JSON.stringify({ storage: 'temporary-cleaned' }));
}
