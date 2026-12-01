import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ApprovalPolicyEngine } from '../src/server/approvals/policy';
import { ApprovalReviewer } from '../src/server/approvals/reviewer';
import { ApprovalCoordinator, type ApprovalDecisionRecord } from '../src/server/approvals/coordinator';
import { NightReplanner } from '../src/server/approvals/replan';
import { SqliteApprovalDecisionLog } from '../src/server/approvals/log';
import { AppStore } from '../src/server/db/store';
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-approval-')); fs.writeFileSync(path.join(root, 'file.ts'), 'synthetic'); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
const engine = new ApprovalPolicyEngine();
const identity = (requestId = 'request1') => ({ sessionId: 'session', turnId: 'turn', connectionId: 'connection', requestId });
const action = (operation: string, target: string, args: string[] = []) => ({ operation, target, arguments: args, reason: 'Synthetic local work' });
it('allows canonical named file operations and metadata while reviewing transitive code', () => {
  expect(engine.evaluate(action('read_file', path.join(root, 'file.ts')), { workspaceRoot: root }).classification).toBe('ALLOW');
  if (process.platform === 'win32') expect(engine.evaluate(action('read_file', path.join(root.toUpperCase(), 'file.ts')), { workspaceRoot: root }).classification).toBe('ALLOW');
  expect(engine.evaluate(action('write_file', path.join(root, 'new.ts')), { workspaceRoot: root }).classification).toBe('ALLOW');
  expect(engine.evaluate(action('check', root, ['git-status']), { workspaceRoot: root }).classification).toBe('ALLOW');
  expect(engine.evaluate(action('check', root, ['build']), { workspaceRoot: root }).classification).toBe('REVIEW');
  expect(engine.evaluate(action('local_commit', root, ['feat: synthetic change']), { workspaceRoot: root }).classification).toBe('REVIEW');
});
it('denies protected targets, outside roots, unknown arguments and all opaque shell execution', () => {
  for (const target of [path.join(root, '.env'), path.join(root, '.git', 'config'), path.join(root, '.ssh', 'id_rsa'), path.join(root, 'key.pem'), path.join(root, '..', 'outside.ts'), path.join(root, '.npmrc'), path.join(root, '.netrc'), path.join(root, '.pypirc'), path.join(root, 'docs', 'SPEC.md')]) expect(engine.evaluate(action('write_file', target), { workspaceRoot: root }).classification).toBe('DENY');
  if (process.platform === 'win32') for (const name of ['.git.', '.env ', 'NUL.txt', 'COM1']) expect(engine.evaluate(action('write_file', path.join(root, name)), { workspaceRoot: root }).classification).toBe('DENY');
  for (const command of ['git push', 'git remote add x y', 'git reset --hard', 'git clean -fd', 'reg add x', 'shutdown /r', 'node -e "danger"', 'npm test && git push']) expect(engine.evaluate(action('opaque_command', root, [command]), { workspaceRoot: root }).classification).toBe('DENY');
  expect(engine.evaluate(action('check', root, ['build', '--danger-full-access']), { workspaceRoot: root }).classification).toBe('DENY');
  expect(engine.evaluate(action('permission_change', root), { workspaceRoot: root }).classification).toBe('DENY');
});
it('runs deterministic policy before independent review and cannot override DENY', async () => {
  const review = vi.fn(async () => ({ decision: 'approve', reason: 'Synthetic review', risk: 'low' })); const records: ApprovalDecisionRecord[] = [];
  const coordinator = new ApprovalCoordinator(engine, new ApprovalReviewer(review), { append: record => records.push(record) });
  const denied = await coordinator.propose(identity(), 'NIGHT', action('opaque_command', root, ['git push']), { workspaceRoot: root });
  expect(denied).toMatchObject({ decision: 'deny', next: 'replan' }); expect(review).not.toHaveBeenCalled();
  const allowed = await coordinator.propose(identity('read'), 'NIGHT', action('read_file', path.join(root, 'file.ts')), { workspaceRoot: root }); expect(allowed).toMatchObject({ decision: 'approve', next: 'execute' }); expect(review).not.toHaveBeenCalled();
  const reviewed = await coordinator.propose(identity('build'), 'AUTO_REVIEW', action('check', root, ['build']), { workspaceRoot: root }); expect(reviewed).toMatchObject({ decision: 'approve', next: 'execute' }); expect(review).toHaveBeenCalledOnce(); expect(records).toHaveLength(3);
});
it('manual decisions are single-use and NIGHT never creates a pending human decision', async () => {
  const coordinator = new ApprovalCoordinator(engine, new ApprovalReviewer(async () => ({ decision: 'deny', reason: 'Synthetic risk', risk: 'medium' })), { append() {} });
  expect(await coordinator.propose(identity(), 'MANUAL', action('check', root, ['build']), { workspaceRoot: root })).toEqual({ decision: 'pending' });
  expect(coordinator.manual(identity(), 'approve')).toMatchObject({ decision: 'approve' }); expect(() => coordinator.manual(identity(), 'approve')).toThrow('approval_request_stale');
  expect(await coordinator.propose(identity('night'), 'NIGHT', action('check', root, ['build']), { workspaceRoot: root })).toMatchObject({ decision: 'deny', next: 'replan' });
  await expect(coordinator.propose(identity('night'), 'NIGHT', action('check', root, ['build']), { workspaceRoot: root })).rejects.toThrow('approval_request_stale');
});
it('fails closed on malformed or timed-out review and denies late approvals after disconnect', async () => {
  const input = { action: action('check', root, ['build']) as Parameters<ApprovalReviewer['decide']>[0]['action'], policy: engine.evaluate(action('check', root, ['build']), { workspaceRoot: root }) };
  expect(await new ApprovalReviewer(async () => ({ decision: 'approve', execute: true })).decide(input)).toMatchObject({ decision: 'deny' });
  expect(await new ApprovalReviewer(() => new Promise(() => {}), 10).decide(input)).toMatchObject({ decision: 'deny' });
  let release: (value: unknown) => void = () => {}; const records: ApprovalDecisionRecord[] = [];
  const coordinator = new ApprovalCoordinator(engine, new ApprovalReviewer(() => new Promise(resolve => { release = resolve; })), { append: record => records.push(record) });
  const pending = coordinator.propose(identity(), 'NIGHT', action('check', root, ['build']), { workspaceRoot: root }); coordinator.invalidateConnection('connection'); release({ decision: 'approve', reason: 'Late', risk: 'low' });
  expect(await pending).toMatchObject({ decision: 'deny', next: 'replan' }); expect(records[0].decision).toBe('deny');
});
it('writes minimal redacted audit records and bounds denial replan', async () => {
  const store = new AppStore(path.join(root, 'data'));
  try {
    const instance = store.activateInstance(path.join(root, 'config'));
    const log = new SqliteApprovalDecisionLog(store, instance.id);
    const coordinator = new ApprovalCoordinator(engine, new ApprovalReviewer(async () => ({ decision: 'deny', reason: `Target ${root} Bearer PRIVATE_FIXTURE_CANARY`, risk: 'high' })), log);
    const outcome = await coordinator.propose(identity(), 'NIGHT', action('check', root, ['build']), { workspaceRoot: root });
    expect(outcome).toMatchObject({ decision: 'deny', next: 'replan' }); const rows = JSON.stringify(log.list()); expect(rows).not.toContain('PRIVATE_FIXTURE_CANARY'); expect(rows).not.toContain(root);
    expect(log.list()[0]).toMatchObject({ reason: 'review_denied_or_expired', policy: 'REVIEW', decision: 'deny' });
    const blocker = vi.fn(), replanner = new NightReplanner(blocker);
    if (outcome.decision === 'pending') throw new Error('night_pending');
    expect(replanner.afterDecision('task', outcome).state).toBe('REPLAN');
    expect(replanner.afterDecision('task', { ...outcome, fingerprint: 'alternative2' }).state).toBe('REPLAN');
    expect(replanner.afterDecision('task', { ...outcome, fingerprint: 'alternative3' })).toMatchObject({ state: 'BACKOFF', retryAfterMs: 30000 }); expect(blocker).toHaveBeenCalledOnce();
    expect(replanner.afterDecision('task', { ...outcome, decision: 'approve' })).toMatchObject({ state: 'BACKOFF', attempt: 3 });
    expect(replanner.afterDecision('task', { ...outcome, decision: 'approve', fingerprint: 'independent-safe-action' })).toMatchObject({ state: 'CONTINUE', attempt: 3 });
    expect(replanner.afterDecision('task', outcome).state).toBe('BACKOFF');
  } finally { store.close(); }
});
it('invalidates automatic and manual decisions when a turn ends without disconnect', async () => {
  let release: (value: unknown) => void = () => {};
  const coordinator = new ApprovalCoordinator(engine, new ApprovalReviewer(() => new Promise(resolve => { release = resolve; })), { append() {} });
  const pending = coordinator.propose(identity(), 'NIGHT', action('check', root, ['build']), { workspaceRoot: root });
  coordinator.invalidateTurn('connection', 'session', 'turn'); release({ decision: 'approve', reason: 'Late turn', risk: 'low' });
  expect(await pending).toMatchObject({ decision: 'deny' });
  const manualId = { ...identity('manual'), turnId: 'other-turn' };
  expect(await coordinator.propose(manualId, 'MANUAL', action('check', root, ['unit']), { workspaceRoot: root })).toMatchObject({ decision: 'pending' });
  coordinator.invalidateTurn('connection', 'session', 'other-turn'); expect(() => coordinator.manual(manualId, 'approve')).toThrow('approval_request_stale');
});
it('does not ask reviewer again for an equivalent denied action after auxiliary allowed work', async () => {
  const review = vi.fn(async () => ({ decision: 'deny', reason: 'Unsafe', risk: 'high' }));
  const coordinator = new ApprovalCoordinator(engine, new ApprovalReviewer(review), { append() {} });
  await coordinator.propose(identity(), 'NIGHT', action('check', root, ['build']), { workspaceRoot: root });
  await coordinator.propose(identity('safe-read'), 'NIGHT', action('read_file', path.join(root, 'file.ts')), { workspaceRoot: root });
  expect(await coordinator.propose(identity('retry'), 'NIGHT', { ...action('check', root, ['build']), reason: 'Different story' }, { workspaceRoot: root })).toMatchObject({ decision: 'deny', next: 'replan' });
  expect(review).toHaveBeenCalledOnce();
});
it('rechecks semantic denials when equivalent independent reviews finish out of order', async () => {
  const releases: ((value: unknown) => void)[] = [];
  const coordinator = new ApprovalCoordinator(engine, new ApprovalReviewer(() => new Promise(resolve => releases.push(resolve))), { append() {} });
  const first = coordinator.propose(identity('parallel1'), 'NIGHT', action('check', root, ['build']), { workspaceRoot: root });
  const second = coordinator.propose(identity('parallel2'), 'NIGHT', action('check', fs.realpathSync.native(root), ['build']), { workspaceRoot: root });
  expect(releases).toHaveLength(2);
  releases[0]({ decision: 'deny', reason: 'First review denied', risk: 'high' }); await first;
  releases[1]({ decision: 'approve', reason: 'Late conflicting approval', risk: 'low' });
  expect(await second).toMatchObject({ decision: 'deny', next: 'replan' });
});
