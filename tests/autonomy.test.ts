import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// Pure recovery policy tests; scheduler/deployment scripts are outside this laboratory scope.
// @ts-expect-error standalone JS module has no declaration file
import { recoveryDecision, continuationDecision, scopedArguments, atomicHeartbeat } from '../scripts/autonomy/recovery.mjs';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-autonomy-')); fs.writeFileSync(path.join(root, 'fixture-only'), 'synthetic'); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });
const owner = { pid: 123, startedAt: 'synthetic-start', executable: 'synthetic-native', user: 'synthetic-user', root: 'synthetic-root', nonce: 'synthetic-nonce', sessionId: '11111111-1111-4111-8111-111111111111', containmentVerified: true };
it('never treats stale heartbeat, reused PID or unknown identity as permission to replace a writer', () => {
  expect(recoveryDecision({ lockAvailable: false }).reason).toBe('writer_lock_busy');
  expect(recoveryDecision({ lockAvailable: true, owner, observed: { ...owner } }).reason).toBe('owned_process_alive');
  expect(recoveryDecision({ lockAvailable: true, owner, observed: { ...owner, startedAt: 'reused-pid' } }).state).toBe('DEGRADED');
  expect(recoveryDecision({ lockAvailable: true, owner, observed: 'unknown' }).action).toBe('none');
  expect(recoveryDecision({ lockAvailable: true, owner: { ...owner, containmentVerified: false }, observed: 'absent', ownershipTransferred: true }).reason).toBe('descendant_containment_unverified');
  expect(recoveryDecision({ lockAvailable: true }).reason).toBe('conversation_owns_work');
  for (const key of ['pid', 'startedAt', 'executable', 'user', 'root', 'nonce']) expect(recoveryDecision({ lockAvailable: true, owner, observed: { ...owner, [key]: 'different' } }).action).toBe('none');
});
it('prepares exact owned resume without prompt replay or --last and bounds retries/completion', () => {
  expect(recoveryDecision({ lockAvailable: true, owner, observed: 'absent', ownershipTransferred: true }).action).toBe('none');
  expect(recoveryDecision({ lockAvailable: true, ownershipTransferred: true, failures: 3, lastFailureAt: 100, now: 100 }).retryAt).toBe(1800100);
  expect(recoveryDecision({ lockAvailable: true, failures: 3, lastFailureAt: 100, now: 900 }).retryAt).toBe(1800100);
  expect(recoveryDecision({ lockAvailable: true, failures: 3, now: 100 }).reason).toBe('backoff_checkpoint_missing');
  expect(recoveryDecision({ lockAvailable: true, ownershipTransferred: true, now: 100, retryAt: 200 }).reason).toBe('retry_not_due');
  expect(recoveryDecision({ complete: true }).state).toBe('DEGRADED');
  expect(recoveryDecision({ complete: true, acceptanceVerified: true }).state).toBe('COMPLETE');
  expect(recoveryDecision({ lockAvailable: true, ownershipTransferred: true }).action).toBe('none');
  const args = scopedArguments(root, owner.sessionId);
  expect(args).toContain(owner.sessionId); expect(args).not.toContain('--last'); expect(args.at(-1)).toBe('-');
  expect(args).toContain('sandbox_mode="workspace-write"'); expect(args).toContain('approval_policy="on-request"');
  expect(args).not.toContain('--ignore-rules'); expect(args).not.toContain('--ignore-user-config');
  expect(args.slice(args.indexOf('-C'), args.indexOf('-C') + 2)).toEqual(['-C', root]);
  expect(() => scopedArguments(root, '--last')).toThrow('invalid_runner_identity');
  expect(recoveryDecision({ lockAvailable: true, owner: { ...owner, sessionId: '--last' }, observed: 'absent', ownershipTransferred: true }).action).toBe('none');
});
it('continues only the existing conversation, without replaying ambiguous effects or unchanged probes', () => {
  const available = { anotherTurnActive: false, quotaAvailable: true };
  expect(continuationDecision({ ...available, independentWork: true }).action).toBe('continue_conversation');
  expect(continuationDecision({ ...available, unchangedBlocker: false }).action).toBe('continue_conversation');
  expect(continuationDecision({ ...available, unchangedBlocker: false, now: 100, retryAt: 200 }).action).toBe('none');
  expect(continuationDecision(available).reason).toBe('blocked_contract_unchanged');
  expect(continuationDecision({ ...available, retryAt: 200, now: 300 }).action).toBe('none');
  for (const invalid of ['broken', NaN, Infinity, null, -1]) for (const key of ['now', 'retryAt']) expect(continuationDecision({ ...available, unchangedBlocker: false, [key]: invalid }).reason).toBe('invalid_retry_checkpoint');
  expect(continuationDecision({ ...available, anotherTurnActive: true, independentWork: true }).action).toBe('none');
  expect(continuationDecision({ ...available, anotherTurnActive: undefined, independentWork: true }).action).toBe('none');
  expect(continuationDecision({ ...available, quotaAvailable: false, independentWork: true }).reason).toBe('quota_unavailable');
  expect(continuationDecision({ ...available, ambiguousEffect: true, independentWork: true }).action).toBe('checkpoint');
});
it('writes a bounded atomic runner heartbeat and leaves no temporary files', () => {
  atomicHeartbeat(root, { updatedAt: new Date().toISOString(), state: 'BACKOFF', phase: 'M4', task: 'synthetic', pid: process.pid });
  expect(JSON.parse(fs.readFileSync(path.join(root, 'heartbeat.json'), 'utf8')).state).toBe('BACKOFF');
  expect(fs.readdirSync(root).filter(name => name.startsWith('.heartbeat-'))).toEqual([]);
  expect(() => atomicHeartbeat(root, { state: 'pretend' })).toThrow('invalid_heartbeat');
});
it('rejects invalid heartbeat types, linked destinations and failed replacement without damaging the old record', () => {
  const record = { updatedAt: new Date().toISOString(), state: 'BACKOFF', phase: 'M4', task: 'synthetic', pid: process.pid };
  atomicHeartbeat(root, record);
  const file = path.join(root, 'heartbeat.json'), old = fs.readFileSync(file, 'utf8');
  for (const change of [{ updatedAt: true }, { updatedAt: 'not-a-date' }, { phase: {} }, { task: [] }, { task: 'x'.repeat(5000) }, { pid: -1 }, { unknown: 'refused' }]) expect(() => atomicHeartbeat(root, { ...record, ...change })).toThrow('invalid_heartbeat');
  const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('synthetic_replace_failure'); });
  expect(() => atomicHeartbeat(root, record)).toThrow('synthetic_replace_failure'); expect(fs.readFileSync(file, 'utf8')).toBe(old); expect(fs.readdirSync(root).some(name => name.startsWith('.heartbeat-'))).toBe(false); rename.mockRestore();
  const linked = path.join(root, 'linked.json'); fs.linkSync(file, linked);
  expect(() => atomicHeartbeat(root, record)).toThrow('unsafe_heartbeat_file'); expect(fs.readFileSync(linked, 'utf8')).toBe(old);
  const directory = path.join(root, 'nested'); fs.mkdirSync(directory); const alias = path.join(root, 'alias'); fs.symlinkSync(directory, alias, 'junction');
  expect(() => atomicHeartbeat(alias, record)).toThrow('unsafe_heartbeat_directory'); expect(fs.readdirSync(directory)).toEqual([]);
});
