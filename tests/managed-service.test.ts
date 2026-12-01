import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentControlRuntime } from '../src/server/runtime/runtime';
let root: string, owner: AgentControlRuntime;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-managed-service-')); fs.writeFileSync(path.join(root, 'fixture-only'), 'synthetic');
  vi.stubEnv('ACC_TESTING', '1'); vi.stubEnv('ACC_FAKE_CODEX', path.resolve('tests/fixtures/fake-codex.mjs')); vi.stubEnv('ACC_FAKE_CODEX_ROOT', root);
  owner = new AgentControlRuntime(path.join(root, 'data'), path.join(root, 'config'));
});
afterEach(async () => { await owner.managed.dispose(); owner.dispose(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
it('integrates NIGHT denied review, independent alternative, approved response and streamed result', async () => {
  const project = owner.store.addProject(owner.instance.id, 'Synthetic', root), service = owner.managed;
  const session = await service.handle({ intent: 'start', projectId: project.id, mode: 'NIGHT' }) as { id: string };
  await service.handle({ intent: 'turn', sessionId: session.id, text: 'tool-replan' });
  await vi.waitFor(() => expect(service.snapshot.sessions[0].state).toBe('completed'));
  expect(service.snapshot.approvals).toEqual([]);
  expect(service.snapshot.decisions).toEqual(expect.arrayContaining([expect.objectContaining({ decision: 'deny', policy: 'REVIEW' }), expect.objectContaining({ decision: 'approve', policy: 'REVIEW' })]));
  expect(service.snapshot.events).toEqual(expect.arrayContaining([expect.objectContaining({ text: 'Action denied. Replan with an independent safe alternative.' }), expect.objectContaining({ text: 'Synthetic approved check completed.\n' })]));
});
it('exposes eligible MANUAL review and resolves it exactly once without executing a command', async () => {
  const project = owner.store.addProject(owner.instance.id, 'Synthetic', root), service = owner.managed;
  const session = await service.handle({ intent: 'start', projectId: project.id, mode: 'MANUAL' }) as { id: string };
  await service.handle({ intent: 'turn', sessionId: session.id, text: 'tool-build' });
  await vi.waitFor(() => expect(service.snapshot.approvals).toHaveLength(1));
  const token = service.snapshot.approvals[0].token;
  await service.handle({ intent: 'approval', token, decision: 'approve' });
  await expect(service.handle({ intent: 'approval', token, decision: 'approve' })).rejects.toThrow('approval_request_stale');
  await vi.waitFor(() => expect(service.snapshot.sessions[0].state).toBe('completed'));
  expect(service.snapshot.decisions[0]).toMatchObject({ decision: 'approve', policy: 'REVIEW' });
});
it('keeps all real runtime operations unavailable despite a registered project', async () => {
  vi.stubEnv('ACC_TESTING', '0'); const project = owner.store.addProject(owner.instance.id, 'Synthetic', root);
  expect(owner.managed.snapshot.capability).toBe('blocked');
  await expect(owner.managed.handle({ intent: 'start', projectId: project.id, mode: 'NIGHT' })).rejects.toThrow('managed_enforcement_unverified');
});
it('removes a server-resolved manual approval while its turn remains active', async () => {
  const project = owner.store.addProject(owner.instance.id, 'Synthetic', root), service = owner.managed;
  const session = await service.handle({ intent: 'start', projectId: project.id, mode: 'MANUAL' }) as { id: string };
  await service.handle({ intent: 'turn', sessionId: session.id, text: 'manual-resolved' });
  await vi.waitFor(() => expect(service.snapshot.approvals).toHaveLength(1));
  const view = service.snapshot.approvals[0]; expect(view).toMatchObject({ operation: 'check', arguments: ['build'], reason: 'Runtime requested a named project check.' }); expect(view.target.toLowerCase()).toBe(project.canonicalPath.toLowerCase());
  await vi.waitFor(() => expect(service.snapshot.approvals).toHaveLength(0));
  await expect(service.handle({ intent: 'approval', token: view.token, decision: 'approve' })).rejects.toThrow('approval_request_stale');
  expect(service.snapshot.sessions[0].state).toBe('running');
  expect(service.snapshot.decisions[0]).toMatchObject({ decision: 'deny' });
});
it('does not send an automatic approval after server resolution during independent review', async () => {
  const project = owner.store.addProject(owner.instance.id, 'Synthetic', root), service = owner.managed;
  const session = await service.handle({ intent: 'start', projectId: project.id, mode: 'AUTO_REVIEW' }) as { id: string };
  await service.handle({ intent: 'turn', sessionId: session.id, text: 'review-resolved' });
  await vi.waitFor(() => expect(service.snapshot.decisions).toHaveLength(1));
  const calls = fs.readFileSync(path.join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(calls.filter(call => typeof call.id === 'string' && call.id.startsWith('fixture-tool-') && !call.method)).toEqual([]);
  expect(service.snapshot.sessions[0].state).toBe('running'); expect(service.snapshot.decisions[0]).toMatchObject({ decision: 'deny' });
});
it('enforces NIGHT backoff, interrupts only its own turn and permits independent work', async () => {
  const project = owner.store.addProject(owner.instance.id, 'Synthetic', root), service = owner.managed;
  const session = await service.handle({ intent: 'start', projectId: project.id, mode: 'NIGHT' }) as { id: string };
  await service.handle({ intent: 'turn', sessionId: session.id, text: 'tool-backoff' });
  await vi.waitFor(() => expect(service.snapshot.blockers[0]?.retryAt).toBeTruthy());
  await vi.waitFor(() => expect(service.snapshot.sessions[0].state).toBe('interrupted'));
  await expect(service.handle({ intent: 'turn', sessionId: session.id, text: 'tool-build' })).rejects.toThrow('managed_task_backoff');
  const independent = await service.handle({ intent: 'start', projectId: project.id, mode: 'NIGHT' }) as { id: string };
  await service.handle({ intent: 'turn', sessionId: independent.id, text: 'tool-build' });
  await vi.waitFor(() => expect(service.snapshot.sessions.find(item => item.id === independent.id)?.state).toBe('completed'));
});
it('records unsupported NIGHT input immediately without a human wait', async () => {
  const project = owner.store.addProject(owner.instance.id, 'Synthetic', root), service = owner.managed;
  const session = await service.handle({ intent: 'start', projectId: project.id, mode: 'NIGHT' }) as { id: string };
  await service.handle({ intent: 'turn', sessionId: session.id, text: 'unsupported-input' });
  await vi.waitFor(() => expect(service.snapshot.blockers[0]?.reason).toContain('Unsupported input'));
  await vi.waitFor(() => expect(service.snapshot.sessions[0].state).toBe('interrupted'));
  expect(service.snapshot.approvals).toEqual([]);
});
it.each(['unsupported-no-turn', 'unsupported-no-identity'])('denies %s, records a blocker and never waits for a human', async text => {
  const project = owner.store.addProject(owner.instance.id, 'Synthetic', root), service = owner.managed;
  const session = await service.handle({ intent: 'start', projectId: project.id, mode: 'NIGHT' }) as { id: string };
  await service.handle({ intent: 'turn', sessionId: session.id, text });
  await vi.waitFor(() => expect(service.snapshot.blockers[0]?.reason).toContain('Unsupported input without complete request identity'));
  await vi.waitFor(() => expect(service.snapshot.sessions[0].state).toBe('interrupted')); expect(service.snapshot.approvals).toEqual([]);
});
it('forgets inactive dashboard metadata without deleting provider data and releases registry removal', async () => {
  const project = owner.store.addProject(owner.instance.id, 'Synthetic', root), service = owner.managed;
  const session = await service.handle({ intent: 'start', projectId: project.id, mode: 'NIGHT' }) as { id: string; threadId: string };
  await service.handle({ intent: 'forget', sessionId: session.id });
  expect(service.snapshot.sessions).toEqual([]); expect(fs.existsSync(path.join(root, session.threadId))).toBe(true);
  owner.store.removeProject(owner.instance.id, project.id); expect(fs.existsSync(path.join(root, 'fixture-only'))).toBe(true);
});
it('preserves numeric and string RPC identity when resolving concurrent manual approvals', async () => {
  const project = owner.store.addProject(owner.instance.id, 'Synthetic', root), service = owner.managed;
  const session = await service.handle({ intent: 'start', projectId: project.id, mode: 'MANUAL' }) as { id: string };
  await service.handle({ intent: 'turn', sessionId: session.id, text: 'mixed-rpc-ids' });
  await vi.waitFor(() => expect(service.snapshot.approvals).toHaveLength(2));
  const numeric = service.snapshot.approvals.find(item => JSON.parse(item.token)[1] === 'number')!;
  const textual = service.snapshot.approvals.find(item => JSON.parse(item.token)[1] === 'string')!;
  await vi.waitFor(() => expect(service.snapshot.approvals.map(item => item.token)).toEqual([textual.token]));
  await expect(service.handle({ intent: 'approval', token: numeric.token, decision: 'approve' })).rejects.toThrow('approval_request_stale');
  await service.handle({ intent: 'approval', token: textual.token, decision: 'approve' });
  await vi.waitFor(() => expect(service.snapshot.sessions[0].state).toBe('completed'));
  const calls = fs.readFileSync(path.join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(calls.filter(call => !call.method && call.result?.success)).toEqual([expect.objectContaining({ id: '1' })]);
});
it('invalidates an in-flight review when a concurrent unsupported request enters backoff', async () => {
  const project = owner.store.addProject(owner.instance.id, 'Synthetic', root), service = owner.managed;
  const session = await service.handle({ intent: 'start', projectId: project.id, mode: 'NIGHT' }) as { id: string };
  await service.handle({ intent: 'turn', sessionId: session.id, text: 'concurrent-backoff' });
  await vi.waitFor(() => expect(service.snapshot.sessions[0].state).toBe('interrupted'));
  await vi.waitFor(() => expect(service.snapshot.decisions.length).toBeGreaterThanOrEqual(2));
  const calls = fs.readFileSync(path.join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(calls.filter(call => !call.method && call.result?.success)).toEqual([]);
  expect(service.snapshot.approvals).toEqual([]);
});
