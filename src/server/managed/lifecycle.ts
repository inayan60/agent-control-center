import { z } from 'zod';
import type { AppStore } from '../db/store';
import { canonicalDirectory } from '../filesystem/policy';
import { AppError } from '../errors';
import { redactText } from '../security/redaction';
import { CodexTransport, type RpcId, type ServerMessage } from '../codex/transport';
import { ManagedRepository } from './repository';
import type { ManagedEvent, ManagedState, SessionMode } from '@/types/managed';

const id = z.string().min(1).max(256).regex(/^[A-Za-z0-9._:-]+$/);
const threadResult = z.object({ thread: z.object({ id }) });
const turnResult = z.object({ turn: z.object({ id, status: z.string() }) });
const identity = z.object({ threadId: id, turnId: id });
const activeStates: ManagedState[] = ['starting', 'running'];

/** Infrastructure only until managed execution enforcement has been proven (D022). */
export class ManagedLifecycle {
  readonly repository: ManagedRepository;
  private transport?: CodexTransport;
  private connecting?: Promise<CodexTransport>;
  private listeners = new Set<(event: ManagedEvent) => void>();
  private operations = new Set<string>();
  private queued = new Map<string, ServerMessage[]>();
  private text = new Map<string, string>();
  private disposed = false;
  private resuming = false;
  constructor(private store: AppStore, private instanceId: string, private factory: () => CodexTransport, private executionVerified = false, private serverRequest?: (sessionId: string, connectionId: string, message: ServerMessage) => Promise<unknown>, private resolvedRequest?: (sessionId: string, connectionId: string, requestId: RpcId) => void, private unsupportedRequest?: (connectionId: string, sessionId?: string) => void) {
    this.repository = new ManagedRepository(store, instanceId);
    // AppStore owns the exclusive process lock. A fresh owner cannot retain live
    // claims from a dead process, and must never replay its ambiguous input.
    for (const session of this.repository.list()) if (activeStates.includes(session.state)) this.repository.update(session.id, 'disconnected');
  }
  subscribe(listener: (event: ManagedEvent) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private emit(event: ManagedEvent) { for (const listener of this.listeners) { try { listener(event); } catch { /* One subscriber cannot break lifecycle. */ } } }
  private state(sessionId: string, state: ManagedState, threadId?: string, turnId?: string | null) { const session = this.repository.update(sessionId, state, threadId, turnId); this.emit({ kind: 'state', sessionId, state }); return session; }
  private checkExecution() { if (this.disposed) throw new AppError('managed_disposed', 503); if (!this.executionVerified) throw new AppError('managed_enforcement_unverified', 503); }
  private async connection() {
    if (this.transport?.connected) return this.transport;
    if (this.connecting) return this.connecting;
    if (this.transport) throw new AppError('managed_resume_required', 409);
    const transport = this.factory(); this.transport = transport;
    transport.subscribe(message => this.receive(message));
    transport.onClosed(() => { this.text.clear(); this.queued.clear(); for (const session of this.repository.list()) if (activeStates.includes(session.state) || session.state === 'idle') this.state(session.id, 'disconnected'); });
    this.connecting = transport.connect().then(() => transport).finally(() => { this.connecting = undefined; });
    return this.connecting;
  }
  private project(sessionId: string) {
    const session = this.repository.get(sessionId);
    const project = this.store.listProjects(this.instanceId).find(item => item.id === session.projectId);
    if (!project) throw new AppError('project_missing', 404);
    return { session, cwd: canonicalDirectory(project.canonicalPath) };
  }
  private parameters(cwd: string) { return { cwd, runtimeWorkspaceRoots: [cwd], sandbox: 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'user', config: { 'analytics.enabled': false } }; }
  async start(projectId: string, mode: SessionMode) {
    this.checkExecution();
    if (this.resuming) throw new AppError('managed_resume_unavailable', 409);
    const session = this.repository.create(projectId, mode);
    try {
      const { cwd } = this.project(session.id), transport = await this.connection();
      const result = threadResult.parse(await transport.request('thread/start', { ...this.parameters(cwd), ...(this.serverRequest ? { dynamicTools: [{ type: 'function', name: 'acc_check', description: 'Request an explicitly named, policy-controlled project check.', inputSchema: { type: 'object', properties: { check: { type: 'string', enum: ['build', 'unit', 'lint'] } }, required: ['check'], additionalProperties: false } }] } : {}) }));
      if (!transport.connected) throw new AppError('codex_disconnected', 503);
      return this.state(session.id, 'idle', result.thread.id, null);
    } catch { this.state(session.id, 'failed'); throw new AppError('managed_start_failed', 503); }
  }
  async turn(sessionId: string, text: string) {
    this.checkExecution();
    if (this.resuming) throw new AppError('managed_resume_unavailable', 409);
    if (!text.trim() || text.length > 24000 || text.includes('\0')) throw new AppError('invalid_prompt');
    const { session } = this.project(sessionId);
    if (!session.threadId || !['idle', 'completed', 'interrupted', 'failed'].includes(session.state) || this.operations.has(sessionId)) throw new AppError('managed_turn_unavailable', 409);
    this.operations.add(sessionId); this.queued.set(sessionId, []); this.text.delete(sessionId); this.state(sessionId, 'starting', undefined, null);
    try {
      const transport = await this.connection();
      const result = turnResult.parse(await transport.request('turn/start', { threadId: session.threadId, input: [{ type: 'text', text }] }));
      if (!transport.connected) throw new AppError('codex_disconnected', 503);
      this.state(sessionId, 'running', undefined, result.turn.id);
      const queued = this.queued.get(sessionId) ?? []; this.queued.delete(sessionId);
      for (const message of queued) this.receive(message);
      return this.repository.get(sessionId);
    } catch { this.state(sessionId, 'disconnected'); throw new AppError('managed_turn_ambiguous', 503); }
    finally { this.operations.delete(sessionId); this.queued.delete(sessionId); }
  }
  async interrupt(sessionId: string) {
    this.checkExecution(); const session = this.repository.get(sessionId);
    if (!session.threadId || !session.turnId || session.state !== 'running' || !this.transport?.connected) throw new AppError('managed_interrupt_unavailable', 409);
    await this.transport.request('turn/interrupt', { threadId: session.threadId, turnId: session.turnId });
  }
  async resume(sessionId: string) {
    this.checkExecution(); const { session, cwd } = this.project(sessionId);
    if (!session.threadId || this.resuming || this.operations.size || this.repository.list().some(item => activeStates.includes(item.state))) throw new AppError('managed_resume_unavailable', 409);
    this.resuming = true;
    try {
      await this.transport?.dispose(); this.checkExecution(); this.transport = undefined;
      const transport = await this.connection();
      const result = threadResult.parse(await transport.request('thread/resume', { threadId: session.threadId, ...this.parameters(cwd), excludeTurns: true }));
      if (!transport.connected) throw new AppError('codex_disconnected', 503);
      if (result.thread.id !== session.threadId) { await transport.dispose(); throw new AppError('managed_identity_changed', 409); }
      // Resume never repeats a prompt. Active-turn hydration is a separate capability.
      return this.state(sessionId, 'idle', result.thread.id, null);
    } finally { this.resuming = false; }
  }
  private receive(message: ServerMessage) {
    if (message.method === 'serverRequest/resolved') {
      const resolved = z.object({ threadId: id, requestId: z.union([id, z.number()]) }).safeParse(message.params);
      const session = resolved.success ? this.repository.list().find(item => item.threadId === resolved.data.threadId) : undefined;
      if (resolved.success && session && this.transport) this.resolvedRequest?.(session.id, this.transport.connectionId, resolved.data.requestId);
      return;
    }
    const lifecycle = message.method === 'turn/started' || message.method === 'turn/completed';
    const params = message.params && typeof message.params === 'object' ? message.params as Record<string, unknown> : {};
    const turn = lifecycle ? z.object({ id, status: z.string() }).safeParse(params.turn) : null;
    const parsed = identity.safeParse(lifecycle ? { threadId: params.threadId, turnId: turn?.success ? turn.data.id : undefined } : params);
    const session = parsed.success ? this.repository.list().find(item => item.threadId === parsed.data.threadId) : undefined;
    if (message.id !== undefined) {
      if (!this.transport?.isPendingRequest(message.id)) return;
      if (!parsed.success && !['item/tool/call', 'item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(message.method)) {
        const thread = z.object({ threadId: id }).safeParse(message.params);
        const owned = thread.success ? this.repository.list().find(item => item.threadId === thread.data.threadId) : undefined;
        this.unsupportedRequest?.(this.transport.connectionId, owned?.id);
        this.transport.rejectRequest(message.id); return;
      }
      const queued = session && this.queued.get(session.id);
      if (queued) { if (queued.length >= 64) this.transport?.dispose(); else queued.push(message); return; }
      const transport = this.transport;
      if (session && parsed.success && session.turnId === parsed.data.turnId && activeStates.includes(session.state) && this.serverRequest && transport) {
        void this.serverRequest(session.id, transport.connectionId, message).then(result => { if (this.transport === transport && transport.connected) try { transport.respond(message.id!, result); } catch { /* Request expired during review. */ } }).catch(() => { if (transport.connected) try { transport.rejectRequest(message.id!); } catch { /* Already expired. */ } });
        return;
      }
      // M1 is denial-only; M2 replaces this with deterministic policy + reviewer.
      if (message.method === 'item/commandExecution/requestApproval' || message.method === 'item/fileChange/requestApproval') this.transport?.respond(message.id, { decision: 'decline' });
      else this.transport?.rejectRequest(message.id);
      if (session) this.emit({ kind: 'approval', sessionId: session.id, text: 'Denied: managed policy integration is not enabled.' });
      return;
    }
    if (!session || !parsed.success) return;
    const queue = this.queued.get(session.id);
    if (queue) { if (queue.length >= 64) this.transport?.dispose(); else queue.push(message); return; }
    if (parsed.data.turnId !== session.turnId || !activeStates.includes(session.state)) return;
    if (message.method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
      const text = (this.text.get(session.id) ?? '') + params.delta;
      if (text.length > 128 * 1024) { this.text.delete(session.id); this.transport?.dispose(); return; }
      // Keep unfinished lines and PEM blocks private so split secrets are never
      // emitted before the complete lexical context can be redacted.
      const sensitivePrefix = /(?:Bearer\s+|(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|session[_-]?cookie|token)\s*[=:]\s*["']?)$/i.test(text);
      const newline = text.includes('-----BEGIN') || sensitivePrefix || !text.endsWith('\n') ? -1 : text.length - 1;
      if (newline >= 0) this.emit({ kind: 'text', sessionId: session.id, text: redactText(text.slice(0, newline + 1)) });
      this.text.set(session.id, text.slice(newline + 1));
    } else if (message.method === 'item/started' || message.method === 'item/completed') {
      const item = z.object({ type: z.enum(['commandExecution', 'fileChange', 'agentMessage', 'dynamicToolCall']) }).safeParse(params.item);
      if (item.success) this.emit({ kind: 'activity', sessionId: session.id, itemType: item.data.type });
    }
    if (message.method === 'turn/started') this.state(session.id, 'running', undefined, parsed.data.turnId);
    if (message.method === 'turn/completed') {
      const turn = z.object({ status: z.enum(['completed', 'failed', 'interrupted']) }).safeParse(params.turn);
      if (turn.success) {
        const text = this.text.get(session.id); this.text.delete(session.id);
        if (text) this.emit({ kind: 'text', sessionId: session.id, text: redactText(text).replace(/-----BEGIN[\s\S]*$/g, '[OMITTED INCOMPLETE PRIVATE BLOCK]') });
        this.state(session.id, turn.data.status, undefined, parsed.data.turnId);
      }
    }
  }
  dispose() { this.disposed = true; const exited = this.transport?.dispose() ?? Promise.resolve(); this.listeners.clear(); this.text.clear(); this.queued.clear(); return exited; }
}
