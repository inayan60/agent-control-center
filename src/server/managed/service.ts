import path from 'node:path';
import fs from 'node:fs';
import { z } from 'zod';
import type { AgentControlRuntime } from '../runtime/runtime';
import { AppError } from '../errors';
import { CodexTransport, type RpcId, type ServerMessage } from '../codex/transport';
import { ManagedLifecycle } from './lifecycle';
import { ApprovalCoordinator, type ApprovalIdentity, type ApprovalOutcome } from '../approvals/coordinator';
import { ApprovalPolicyEngine } from '../approvals/policy';
import { ApprovalReviewer } from '../approvals/reviewer';
import { SqliteApprovalDecisionLog } from '../approvals/log';
import { NightReplanner } from '../approvals/replan';
import type { ManagedEvent, ManagedSession } from '@/types/managed';

const sessionId = z.string().uuid();
export const managedInput = z.discriminatedUnion('intent', [
  z.object({ intent: z.literal('start'), projectId: sessionId, mode: z.enum(['MANUAL', 'AUTO_REVIEW', 'NIGHT']) }).strict(),
  z.object({ intent: z.literal('turn'), sessionId, text: z.string().min(1).max(24000) }).strict(),
  z.object({ intent: z.enum(['interrupt', 'resume', 'forget']), sessionId }).strict(),
  z.object({ intent: z.literal('approval'), token: z.string().min(1).max(512), decision: z.enum(['approve', 'deny']) }).strict(),
]);
interface ApprovalView { token: string; sessionId: string; operation: string; arguments: string[]; target: string; reason: string }
interface PendingApproval extends ApprovalView { identity: ApprovalIdentity; resolve: (outcome: ApprovalOutcome) => void; timer: ReturnType<typeof setTimeout> }
export interface ManagedSnapshot { capability: 'blocked' | 'fixture'; explanation: string; sessions: ManagedSession[]; events: ManagedEvent[]; approvals: ApprovalView[]; decisions: unknown[]; blockers: { sessionId: string; reason: string; retryAt?: string }[]; updatedAt: string }

/** Runtime-owned integration. Real inference stays off until D022 is closed. */
export class ManagedService {
  readonly lifecycle: ManagedLifecycle;
  private log: SqliteApprovalDecisionLog;
  private coordinator: ApprovalCoordinator;
  private replanner: NightReplanner;
  private listeners = new Set<(snapshot: ManagedSnapshot) => void>();
  private events: ManagedEvent[] = [];
  private pending = new Map<string, PendingApproval>();
  private activeRequests = new Map<string, ApprovalIdentity>();
  private blockers: ManagedSnapshot['blockers'] = [];
  private backoff = new Map<string, number>();
  private interrupting = new Set<string>();
  readonly fixture: boolean;
  constructor(private owner: AgentControlRuntime) {
    const script = path.resolve('tests/fixtures/fake-codex.mjs');
    const root = process.env.ACC_FAKE_CODEX_ROOT;
    this.fixture = process.env.ACC_TESTING === '1' && process.env.ACC_FAKE_CODEX === script && Boolean(root && path.isAbsolute(root) && fs.existsSync(path.join(root, 'fixture-only')));
    this.log = new SqliteApprovalDecisionLog(owner.store, owner.instance.id);
    // Explicit fake reviewer only. Never label these canned decisions live inference.
    const reviewer = new ApprovalReviewer(async input => {
      if (!this.fixture) return { decision: 'deny', reason: 'Live reviewer enforcement unavailable.', risk: 'high' };
      await new Promise(resolve => setTimeout(resolve, 100));
      return { decision: input.action.arguments.includes('build') ? 'approve' : 'deny', reason: 'Synthetic independent reviewer fixture.', risk: 'low' };
    }, 2000);
    this.coordinator = new ApprovalCoordinator(new ApprovalPolicyEngine(), reviewer, this.log);
    this.replanner = new NightReplanner((sessionId, reason) => { this.blockers = [...this.blockers.filter(item => item.sessionId !== sessionId), { sessionId, reason }].slice(-100); });
    const factory = () => {
      if (!this.fixture || !root) throw new AppError('managed_enforcement_unverified', 503);
      const transport = new CodexTransport({ executable: process.execPath, args: [script], cwd: root, env: { ...process.env, ACC_FAKE_CODEX_ROOT: root }, timeoutMs: 20000 });
      transport.onClosed(() => { this.coordinator.invalidateConnection(transport.connectionId); for (const [key, request] of this.activeRequests) if (request.connectionId === transport.connectionId) this.activeRequests.delete(key); this.expirePending(); });
      return transport;
    };
    this.lifecycle = new ManagedLifecycle(owner.store, owner.instance.id, factory, this.fixture, (id, connection, message) => this.request(id, connection, message), (id, connection, requestId) => this.resolved(id, connection, requestId), (_connection, sessionId) => {
      const sessions = this.lifecycle.repository.list().filter(item => (!sessionId || item.id === sessionId) && item.mode === 'NIGHT' && ['running', 'starting'].includes(item.state));
      for (const session of sessions) this.enterBackoff(session.id, 'Unsupported input without complete request identity. No permission granted.');
      if (!sessions.length) { this.blockers = [...this.blockers, { sessionId: sessionId ?? 'runtime', reason: 'Unsupported runtime request denied without sufficient identity.' }].slice(-100); this.publish(); }
    });
    this.lifecycle.subscribe(event => {
      this.events = [...this.events, event].slice(-100);
      const session = this.lifecycle.repository.get(event.sessionId);
      if (event.kind === 'state' && event.state === 'running' && (this.backoff.get(session.id) ?? 0) > Date.now()) this.interruptPaused(session.id);
      if (event.kind === 'state' && event.state && ['completed', 'failed', 'interrupted', 'disconnected'].includes(event.state)) {
        for (const request of this.activeRequests.values()) if (request.sessionId === session.id) this.coordinator.invalidateTurn(request.connectionId, session.id, request.turnId);
        this.expirePending(session.id);
      }
      this.publish();
    });
  }
  get snapshot(): ManagedSnapshot { return { capability: this.fixture ? 'fixture' : 'blocked', explanation: this.fixture ? 'Synthetic Codex and reviewer fixtures. No inference or real tools.' : 'Managed execution is unavailable until complete tool restriction and policy enforcement are verified for this Codex build.', sessions: this.lifecycle.repository.list(), events: this.events, approvals: [...this.pending.values()].map(({ token, sessionId, operation, arguments: args, target, reason }) => ({ token, sessionId, operation, arguments: args, target, reason })), decisions: this.log.list(), blockers: this.blockers, updatedAt: new Date().toISOString() }; }
  subscribe(listener: (snapshot: ManagedSnapshot) => void) { this.listeners.add(listener); listener(this.snapshot); return () => { this.listeners.delete(listener); }; }
  private publish() { const snapshot = this.snapshot; for (const listener of this.listeners) try { listener(snapshot); } catch { /* One stream cannot break runtime. */ } }
  private expireToken(token: string) {
    const pending = this.pending.get(token); if (!pending) return;
    this.pending.delete(token); clearTimeout(pending.timer); this.coordinator.invalidateRequest(pending.identity);
    pending.resolve({ decision: 'deny', next: 'return', reason: 'Request expired.', fingerprint: '' });
  }
  private expirePending(sessionId?: string) {
    for (const [token, pending] of this.pending) if (!sessionId || pending.sessionId === sessionId) this.expireToken(token);
    this.publish();
  }
  private token(connectionId: string, requestId: RpcId) { return JSON.stringify([connectionId, typeof requestId, requestId]); }
  private resolved(sessionId: string, connectionId: string, requestId: RpcId) {
    const token = this.token(connectionId, requestId), identity = this.activeRequests.get(token);
    if (!identity || identity.sessionId !== sessionId) return;
    this.coordinator.invalidateRequest(identity); this.activeRequests.delete(token); this.expireToken(token); this.publish();
  }
  private enterBackoff(sessionId: string, reason: string, retryAfterMs = 30000) {
    const until = Date.now() + retryAfterMs; this.backoff.set(sessionId, until);
    for (const request of this.activeRequests.values()) if (request.sessionId === sessionId) this.coordinator.invalidateRequest(request);
    this.expirePending(sessionId);
    this.blockers = [...this.blockers.filter(item => item.sessionId !== sessionId), { sessionId, reason, retryAt: new Date(until).toISOString() }].slice(-100);
    this.interruptPaused(sessionId); this.publish();
  }
  private interruptPaused(sessionId: string) {
    if (this.interrupting.has(sessionId) || this.lifecycle.repository.get(sessionId).state !== 'running') return;
    this.interrupting.add(sessionId);
    void this.lifecycle.interrupt(sessionId).catch(() => {}).finally(() => this.interrupting.delete(sessionId));
  }
  private async request(sessionId: string, connectionId: string, message: ServerMessage) {
    const session = this.lifecycle.repository.get(sessionId);
    const project = this.owner.store.listProjects(this.owner.instance.id).find(item => item.id === session.projectId);
    if (!project || !session.turnId || message.id === undefined) throw new AppError('managed_request_invalid');
    const identity: ApprovalIdentity = { sessionId, connectionId, turnId: session.turnId, requestId: JSON.stringify([typeof message.id, message.id]) };
    const requestToken = this.token(connectionId, message.id);
    this.activeRequests.set(requestToken, identity);
    try {
    const params = message.params as Record<string, unknown>;
    const dynamic = message.method === 'item/tool/call';
    const check = dynamic && params.tool === 'acc_check' && params.namespace === null ? z.object({ check: z.enum(['build', 'unit', 'lint']) }).strict().safeParse(params.arguments) : null;
    const unsupported = !['item/tool/call', 'item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(message.method);
    const waitingBackoff = (this.backoff.get(sessionId) ?? 0) > Date.now();
    const action = check?.success && !waitingBackoff ? { operation: 'check', target: project.canonicalPath, arguments: [check.data.check], reason: 'Runtime requested a named project check.' } : { operation: 'opaque_command', target: project.canonicalPath, arguments: [], reason: 'Unrestricted or paused runtime request denied.' };
    let outcome = await this.coordinator.propose(identity, session.mode, action, { workspaceRoot: project.canonicalPath });
    const current = this.lifecycle.repository.get(sessionId);
    if (current.turnId !== session.turnId || current.state !== 'running' || !this.activeRequests.has(requestToken)) { this.coordinator.invalidateRequest(identity); throw new AppError('approval_request_stale', 409); }
    if (unsupported && session.mode === 'NIGHT') this.enterBackoff(sessionId, 'Unsupported input, authentication or elicitation request. Continue independent work.');
    if (outcome.decision === 'pending') {
      const token = requestToken;
      outcome = await new Promise<ApprovalOutcome>(resolve => {
        const timer = setTimeout(() => { this.expireToken(token); this.publish(); }, 15000);
        this.pending.set(token, { token, sessionId, operation: action.operation, arguments: action.arguments, target: project.canonicalPath, reason: action.reason, identity, resolve, timer }); this.publish();
      });
    }
    const latest = this.lifecycle.repository.get(sessionId);
    if (outcome.decision === 'approve' && (latest.turnId !== session.turnId || latest.state !== 'running' || !this.activeRequests.has(requestToken) || (this.backoff.get(sessionId) ?? 0) > Date.now())) throw new AppError('approval_request_stale', 409);
    if (session.mode === 'NIGHT') {
      const plan = this.replanner.afterDecision(sessionId, outcome);
      if (plan.state === 'BACKOFF') this.enterBackoff(sessionId, 'Repeated denied work is paused. Continue an independent task.', plan.retryAfterMs);
      if (plan.state !== 'CONTINUE') this.events = [...this.events, { kind: 'activity' as const, sessionId, text: plan.state === 'REPLAN' ? 'Action denied. Replan with an independent safe alternative.' : 'Task in backoff. Continue independent work.' }].slice(-100);
    }
    this.publish();
    if (dynamic) return { success: outcome.decision === 'approve', contentItems: [{ type: 'inputText', text: outcome.decision === 'approve' ? 'Synthetic check completed. No real command executed.' : 'Action denied. Replan safely; do not repeat equivalent semantics.' }] };
    if (message.method === 'item/commandExecution/requestApproval' || message.method === 'item/fileChange/requestApproval') return { decision: 'decline' };
    throw new AppError('managed_request_unsupported');
    } finally { this.activeRequests.delete(requestToken); }
  }
  async handle(input: z.infer<typeof managedInput>) {
    if (input.intent === 'approval') {
      const pending = this.pending.get(input.token); if (!pending) throw new AppError('approval_request_stale', 409);
      this.pending.delete(input.token); clearTimeout(pending.timer); pending.resolve(this.coordinator.manual(pending.identity, input.decision)); this.publish(); return { accepted: true };
    }
    let result;
    if (input.intent === 'start') result = await this.lifecycle.start(input.projectId, input.mode);
    else if (input.intent === 'turn') {
      if ((this.backoff.get(input.sessionId) ?? 0) > Date.now()) throw new AppError('managed_task_backoff', 409);
      result = await this.lifecycle.turn(input.sessionId, input.text);
    }
    else if (input.intent === 'interrupt') result = await this.lifecycle.interrupt(input.sessionId);
    else if (input.intent === 'forget') {
      this.lifecycle.repository.forget(input.sessionId); this.events = this.events.filter(event => event.sessionId !== input.sessionId); this.blockers = this.blockers.filter(blocker => blocker.sessionId !== input.sessionId); this.backoff.delete(input.sessionId);
    }
    else result = await this.lifecycle.resume(input.sessionId);
    this.publish(); return result ?? { accepted: true };
  }
  dispose() { this.expirePending(); const exited = this.lifecycle.dispose(); this.listeners.clear(); this.events = []; return exited; }
}
