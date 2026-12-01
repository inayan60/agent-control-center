import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppStore } from '../src/server/db/store';
import { CodexTransport } from '../src/server/codex/transport';
import { ManagedLifecycle } from '../src/server/managed/lifecycle';
import type { ManagedEvent } from '../src/types/managed';
let root: string, store: AppStore, lifecycle: ManagedLifecycle, projectId: string, instanceId: string;
const events: ManagedEvent[] = [];
let transports: CodexTransport[] = [];
function factory() { const transport = new CodexTransport({ executable: process.execPath, args: [path.resolve('tests/fixtures/fake-codex.mjs')], cwd: root, env: { ...process.env, ACC_FAKE_CODEX_ROOT: root }, timeoutMs: 2000 }); transports.push(transport); return transport; }
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-managed-')); fs.writeFileSync(path.join(root, 'fixture-only'), 'synthetic');
  store = new AppStore(path.join(root, 'data')); instanceId = store.activateInstance(path.join(root, 'config')).id;
  projectId = store.addProject(instanceId, 'Synthetic', root).id; lifecycle = new ManagedLifecycle(store, instanceId, factory, true); events.length = 0; lifecycle.subscribe(event => events.push(event));
});
afterEach(async () => { lifecycle.dispose(); await Promise.all(transports.map(transport => transport.dispose())); transports = []; store.close(); fs.rmSync(root, { recursive: true, force: true }); });
const calls = () => fs.readFileSync(path.join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
it('starts owned threads, streams whitelisted events and never persists raw text', async () => {
  const session = await lifecycle.start(projectId, 'NIGHT'); expect(session.ownership).toBe('managed'); expect(session.threadId).toBeTruthy();
  await lifecycle.turn(session.id, '& calc\n%PATH%'); await vi.waitFor(() => expect(lifecycle.repository.get(session.id).state).toBe('completed'));
  expect(events.filter(event => event.kind === 'text').map(event => event.text).join('')).toBe('Synthetic\nstream');
  expect(JSON.stringify(events)).not.toContain('PRIVATE_FIXTURE_CANARY');
  expect(calls().find(call => call.method === 'turn/start').params.input).toEqual([{ type: 'text', text: '& calc\n%PATH%' }]);
  const row = store.database.prepare('SELECT * FROM managed_sessions').get();
  expect(Object.keys(row as object).sort()).toEqual(['id', 'instance_id', 'provider', 'project_id', 'thread_id', 'turn_id', 'mode', 'state', 'created_at', 'updated_at'].sort());
  for (const canary of ['Synthetic', 'PRIVATE_FIXTURE_CANARY', '& calc']) expect(JSON.stringify(row)).not.toContain(canary);
  expect(calls().find(call => call.method === 'thread/start').params.approvalsReviewer).toBe('user');
});
it('interrupts, resumes the exact persisted own thread after restart and does not replay a turn', async () => {
  const session = await lifecycle.start(projectId, 'AUTO_REVIEW'); await lifecycle.turn(session.id, 'hold');
  await vi.waitFor(() => expect(lifecycle.repository.get(session.id).state).toBe('running')); await lifecycle.interrupt(session.id);
  await vi.waitFor(() => expect(lifecycle.repository.get(session.id).state).toBe('interrupted'));
  lifecycle.dispose(); lifecycle = new ManagedLifecycle(store, instanceId, factory, true);
  const resumed = await lifecycle.resume(session.id); expect(resumed.threadId).toBe(session.threadId); expect(resumed.state).toBe('idle');
  expect(calls().filter(call => call.method === 'turn/start')).toHaveLength(1);
  await expect(lifecycle.resume('external-thread')).rejects.toThrow('managed_session_missing');
});
it('denies server approvals once and refuses stale responses and dangerous RPC methods', async () => {
  const session = await lifecycle.start(projectId, 'MANUAL'); await lifecycle.turn(session.id, 'approve');
  await vi.waitFor(() => expect(calls().some(call => call.id === 'fixture-approval' && call.result?.decision === 'decline')).toBe(true));
  expect(() => transports[0].respond('fixture-approval', { decision: 'accept' })).toThrow('codex_request_stale');
  await expect(transports[0].request('thread/shellCommand' as 'turn/start', {})).rejects.toThrow('codex_method_denied');
});
it.each(['crash', 'malformed', 'oversized'])('preserves disconnected/ambiguous state on %s and never retries input', async text => {
  const session = await lifecycle.start(projectId, 'NIGHT'); await lifecycle.turn(session.id, text).catch(() => {});
  await vi.waitFor(() => expect(lifecycle.repository.get(session.id).state).toBe('disconnected'));
  expect(calls().filter(call => call.method === 'turn/start')).toHaveLength(1);
});
it('keeps production execution unavailable until enforcement is proven and isolates ownership', async () => {
  const disabled = new ManagedLifecycle(store, instanceId, factory);
  await expect(disabled.start(projectId, 'NIGHT')).rejects.toThrow('managed_enforcement_unverified'); disabled.dispose();
  const session = await lifecycle.start(projectId, 'MANUAL');
  const other = new ManagedLifecycle(store, store.activateInstance(path.join(root, 'other-config')).id, factory, true);
  expect(other.repository.list()).toEqual([]); await expect(other.resume(session.id)).rejects.toThrow('managed_session_missing'); other.dispose();
});
it('reconciles persisted active states after hard restart without replaying input', async () => {
  const session = await lifecycle.start(projectId, 'NIGHT');
  lifecycle.dispose();
  // Simulate the DB left by an ungraceful process death: no dispose transition.
  lifecycle.repository.update(session.id, 'running', undefined, 'fixture-dead-turn');
  store.close(); store = new AppStore(path.join(root, 'data'));
  lifecycle = new ManagedLifecycle(store, instanceId, factory, true);
  expect(lifecycle.repository.get(session.id).state).toBe('disconnected');
  expect((await lifecycle.resume(session.id)).state).toBe('idle');
  expect(calls().filter(call => call.method === 'turn/start')).toHaveLength(0);
});
it('upgrades a V1 v4 fixture preserving project and settings rows on reopen', () => {
  lifecycle.dispose();
  store.database.exec('DROP TABLE managed_sessions; DROP TABLE approval_decisions; PRAGMA user_version=4;');
  store.database.prepare('INSERT INTO app_settings(key,value) VALUES (?,?)').run('fixtureV1Sentinel', 'preserved');
  store.close(); store = new AppStore(path.join(root, 'data'));
  expect(store.database.pragma('user_version', { simple: true })).toBeGreaterThanOrEqual(5);
  expect(store.listProjects(instanceId).map(project => project.id)).toContain(projectId);
  expect(store.database.prepare('SELECT value FROM app_settings WHERE key=?').get('fixtureV1Sentinel')).toEqual({ value: 'preserved' });
  lifecycle = new ManagedLifecycle(store, instanceId, factory, true); expect(lifecycle.repository.list()).toEqual([]);
});
it('upgrades v5 preserving existing managed thread identity while adding approval audit', async () => {
  const session = await lifecycle.start(projectId, 'NIGHT'); lifecycle.dispose();
  store.database.exec('DROP TABLE approval_decisions; PRAGMA user_version=5;'); store.close();
  store = new AppStore(path.join(root, 'data')); lifecycle = new ManagedLifecycle(store, instanceId, factory, true);
  expect(lifecycle.repository.get(session.id).threadId).toBe(session.threadId);
  expect(store.database.prepare('SELECT count(*) AS count FROM approval_decisions').get()).toEqual({ count: 0 });
});
it('rejects late old-turn notifications during a new start and redacts split secrets', async () => {
  const session = await lifecycle.start(projectId, 'NIGHT'); await lifecycle.turn(session.id, 'hold');
  await lifecycle.interrupt(session.id); await vi.waitFor(() => expect(lifecycle.repository.get(session.id).state).toBe('interrupted'));
  const old = lifecycle.repository.get(session.id).turnId;
  await lifecycle.turn(session.id, 'late'); await vi.waitFor(() => expect(lifecycle.repository.get(session.id).state).toBe('completed'));
  expect(lifecycle.repository.get(session.id).turnId).not.toBe(old);
  await lifecycle.turn(session.id, 'multiline'); await vi.waitFor(() => expect(lifecycle.repository.get(session.id).state).toBe('completed'));
  for (const canary of ['PRIVATE_PARTIAL_CANARY', 'PRIVATE_PASSWORD_CANARY']) expect(JSON.stringify(events)).not.toContain(canary);
  await lifecycle.turn(session.id, 'secret'); await vi.waitFor(() => expect(lifecycle.repository.get(session.id).state).toBe('completed'));
  expect(JSON.stringify(events)).not.toContain('PRIVATE_SPLIT_CANARY');
  for (const canary of ['PRIVATE_TOKEN_CANARY', 'PRIVATE_PASSWORD_CANARY', 'PRIVATE_PEM_CANARY', 'PRIVATE_MULTILINE_CANARY', 'PRIVATE_MULTILINE_PASSWORD_CANARY']) expect(JSON.stringify(events)).not.toContain(canary);
  await lifecycle.turn(session.id, 'incomplete-pem'); await vi.waitFor(() => expect(lifecycle.repository.get(session.id).state).toBe('completed'));
  expect(JSON.stringify(events)).not.toContain('DUMMY_INCOMPLETE_CANARY');
  expect(JSON.stringify(events)).not.toContain('PRIVATE_FIRST_PEM_CANARY');
});
it('never resurrects idle after a valid thread RPC and malformed frame in the same chunk', async () => {
  fs.writeFileSync(path.join(root, 'malformed-thread-start'), 'synthetic');
  await expect(lifecycle.start(projectId, 'NIGHT')).rejects.toThrow('managed_start_failed');
  expect(lifecycle.repository.list()[0].state).toBe('failed');
  fs.unlinkSync(path.join(root, 'malformed-thread-start'));
  lifecycle.dispose(); lifecycle = new ManagedLifecycle(store, instanceId, factory, true);
  const session = await lifecycle.start(projectId, 'NIGHT'); lifecycle.dispose();
  lifecycle = new ManagedLifecycle(store, instanceId, factory, true);
  fs.writeFileSync(path.join(root, 'malformed-thread-resume'), 'synthetic');
  await expect(lifecycle.resume(session.id)).rejects.toThrow(); expect(lifecycle.repository.get(session.id).state).toBe('disconnected');
});
it('shares initialization between concurrent managed thread starts', async () => {
  const sessions = await Promise.all([lifecycle.start(projectId, 'NIGHT'), lifecycle.start(projectId, 'NIGHT')]);
  expect(sessions.every(session => session.state === 'idle')).toBe(true); expect(transports).toHaveLength(1);
  expect(new Set(sessions.map(session => session.threadId)).size).toBe(2);
});
it.skipIf(process.platform !== 'win32')('closes the owned app-server subtree before exact-thread resume without replay', async () => {
  const session = await lifecycle.start(projectId, 'NIGHT'); await lifecycle.turn(session.id, 'tree-hold');
  await vi.waitFor(() => expect(fs.existsSync(path.join(root, 'descendant.json'))).toBe(true));
  const pids = ['tree', 'grandchild', 'descendant'].map(name => JSON.parse(fs.readFileSync(path.join(root, name + '.json'), 'utf8')).pid);
  await transports[0].dispose();
  await vi.waitFor(() => expect(pids.map(pid => { try { process.kill(pid, 0); return true; } catch { return false; } })).toEqual([false, false, false]));
  expect(lifecycle.repository.get(session.id).state).toBe('disconnected');
  expect((await lifecycle.resume(session.id)).threadId).toBe(session.threadId); expect(calls().filter(call => call.method === 'turn/start')).toHaveLength(1);
});
it.skipIf(process.platform !== 'win32')('contains a timed-out app-server subtree without replaying its ambiguous turn', async () => {
  const session = await lifecycle.start(projectId, 'NIGHT');
  await expect(lifecycle.turn(session.id, 'tree-timeout')).rejects.toThrow('managed_turn_ambiguous');
  await transports[0].dispose();
  const pids = ['tree', 'grandchild', 'descendant'].map(name => JSON.parse(fs.readFileSync(path.join(root, name + '.json'), 'utf8')).pid);
  await vi.waitFor(() => expect(pids.map(pid => { try { process.kill(pid, 0); return true; } catch { return false; } })).toEqual([false, false, false]));
  expect(calls().filter(call => call.method === 'turn/start')).toHaveLength(1);
});
it('serializes resume behind old process closure and rejects concurrent ownership changes', async () => {
  const session = await lifecycle.start(projectId, 'NIGHT'), old = transports[0], dispose = old.dispose.bind(old);
  let release = () => {}; const barrier = new Promise<void>(resolve => { release = resolve; });
  const held = vi.spyOn(old, 'dispose').mockImplementation(() => { void dispose(); return barrier; });
  try {
    const resumed = lifecycle.resume(session.id); await Promise.resolve();
    expect(transports).toHaveLength(1);
    await expect(lifecycle.resume(session.id)).rejects.toThrow('managed_resume_unavailable');
    await expect(lifecycle.start(projectId, 'NIGHT')).rejects.toThrow('managed_resume_unavailable');
    await expect(lifecycle.turn(session.id, 'synthetic')).rejects.toThrow('managed_resume_unavailable');
    release(); expect((await resumed).threadId).toBe(session.threadId); expect(transports).toHaveLength(2);
  } finally { release(); held.mockRestore(); }
});
