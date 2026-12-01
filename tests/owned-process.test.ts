import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { spawnOwnedProcess } from '../src/server/platform/owned-process';
// @ts-expect-error standalone build module has no declaration file
import { nativeProcessHost } from '../scripts/native-process-host.mjs';

let root: string;
const owned = new Set<ChildProcess>();
const fixture = path.resolve('tests/fixtures/owned-process.mjs');
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-owned-process-')); fs.writeFileSync(path.join(root, 'fixture-only'), 'synthetic'); });
afterEach(async () => {
  for (const child of owned) if (child.exitCode === null && child.signalCode === null) { const exited = new Promise(resolve => child.once('exit', resolve)); child.kill(); await exited; }
  owned.clear(); fs.rmSync(root, { recursive: true, force: true });
});
function start(mode: string, args: string[] = []) { const child = spawnOwnedProcess(process.execPath, [fixture, root, mode, ...args], { cwd: root, env: { ...process.env, ACC_OWNED_FIXTURE_MARKER: 'synthetic-only' } }); owned.add(child); return child; }
async function record(name: string) { await vi.waitFor(() => expect(fs.existsSync(path.join(root, name + '.json'))).toBe(true), { timeout: 5000 }); return JSON.parse(fs.readFileSync(path.join(root, name + '.json'), 'utf8')); }
function alive(pid: number) { try { process.kill(pid, 0); return true; } catch { return false; } }
async function gone(pids: number[]) { await vi.waitFor(() => expect(pids.map(alive)).toEqual(pids.map(() => false)), { timeout: 5000 }); }

describe.skipIf(process.platform !== 'win32')('native Windows owned job host', () => {
  it('preserves literal argv and stdin without shell interpretation', async () => {
    const args = ['', '& calc', '&& calc', '| calc', '|| calc', '^', '"', "'", '%PATH%', '!PATH!', ';', '>', '<', '(', ')', '\r\n', 'trailing\\', 'space \\', 'before\\"after', '\u00e7\u00e3\u6f22'];
    const child = start('argv', args); let output = '', diagnostics = '';
    child.stdout.on('data', chunk => { output += chunk.toString(); }); child.stderr.on('data', chunk => { diagnostics += chunk.toString(); });
    child.stdin.write('synthetic & calc %PATH%\n');
    await vi.waitFor(() => expect(output, diagnostics).toContain('synthetic & calc %PATH%'), { timeout: 5000 });
    expect((await record('argv'))).toEqual(args); expect(await record('environment')).toEqual({ cwd: root, marker: 'synthetic-only' }); child.stdin.end();
    await new Promise(resolve => child.once('exit', resolve)); expect(child.exitCode).toBe(0);
  });
  it('closes its job on abrupt host death and terminates ordinary child descendants', async () => {
    const child = start('tree'); const pids = [(await record('tree')).pid, (await record('grandchild')).pid, (await record('descendant')).pid];
    expect(pids.every(alive)).toBe(true); child.kill(); await gone(pids);
  });
  it('closes its job when the contained root exits normally', async () => {
    const child = start('exit-tree'); const pids = [(await record('exit-tree')).pid, (await record('grandchild')).pid, (await record('descendant')).pid];
    await gone(pids); await vi.waitFor(() => expect(child.exitCode).toBe(0));
  });
  it('monitors its pinned Node parent and cleans up after parent death', async () => {
    const wrapper = spawn(process.execPath, [fixture, root, 'wrapper', nativeProcessHost()], { shell: false, windowsHide: true, stdio: 'ignore' }); owned.add(wrapper);
    const wrapperRecord = await record('wrapper');
    const pids = [wrapperRecord.hostPid, (await record('tree')).pid, (await record('grandchild')).pid, (await record('descendant')).pid];
    wrapper.kill(); await gone(pids);
  });
  it('refuses an unrelated parent identity before creating any child', async () => {
    const child = spawn(nativeProcessHost(), ['0', process.execPath, fixture, root, 'tree'], { shell: false, windowsHide: true, stdio: 'pipe' }); owned.add(child);
    await new Promise(resolve => child.once('exit', resolve)); expect(child.exitCode).toBe(121); expect(fs.existsSync(path.join(root, 'tree.json'))).toBe(false);
  });
  it('rejects binary cache replacement against its in-memory trusted compilation digest', () => {
    const executable = nativeProcessHost(), original = fs.readFileSync(executable);
    try { fs.writeFileSync(executable, 'MZsynthetic-cache-replacement'); expect(() => nativeProcessHost()).toThrow('native_helper_untrusted'); }
    finally { fs.writeFileSync(executable, original); }
    expect(nativeProcessHost()).toBe(executable);
  });
  it('propagates a nonzero native-child exit code', async () => {
    const child = start('exit-code'); await new Promise(resolve => child.once('exit', resolve)); expect(child.exitCode).toBe(7);
  });
  it('contains an ordinary detached Node descendant in the same job', async () => {
    const child = start('detached-tree'); const pids = [(await record('detached-tree')).pid, (await record('grandchild')).pid, (await record('descendant')).pid]; child.kill(); await gone(pids);
  });
});
