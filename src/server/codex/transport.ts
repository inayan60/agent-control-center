import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../errors';
import { spawnOwnedProcess } from '../platform/owned-process';

export type RpcId = string | number;
export interface ServerMessage { method: string; params: unknown; id?: RpcId }
export interface CodexProcessOptions { executable: string; cwd: string; args: string[]; env?: NodeJS.ProcessEnv; timeoutMs?: number }
interface Pending { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }

/** Owned stdio transport only. No shell, shared daemon proxy or arbitrary browser RPC. */
export class CodexTransport {
  readonly connectionId = randomUUID();
  private child?: ChildProcessWithoutNullStreams;
  private pending = new Map<number, Pending>();
  private requests = new Map<RpcId, { timer: ReturnType<typeof setTimeout>; threadId?: string }>();
  private listeners = new Set<(message: ServerMessage) => void>();
  private closedListeners = new Set<() => void>();
  private buffer = '';
  private sequence = 0;
  private closed = false;
  private initialized = false;
  private exited: Promise<void> = Promise.resolve();
  constructor(private options: CodexProcessOptions) {}
  get connected() { return this.initialized && !this.closed; }
  subscribe(listener: (message: ServerMessage) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  onClosed(listener: () => void) { this.closedListeners.add(listener); return () => { this.closedListeners.delete(listener); }; }
  async connect() {
    if (this.child || this.closed) throw new AppError('codex_connection_used', 409);
    const { executable, cwd, args } = this.options;
    if (!path.isAbsolute(executable) || !path.isAbsolute(cwd) || /\.(cmd|bat|ps1)$/i.test(executable)) throw new AppError('codex_native_required', 503);
    const fd = fs.openSync(executable, 'r');
    const magic = Buffer.alloc(4);
    try { fs.readSync(fd, magic, 0, 4, 0); } finally { fs.closeSync(fd); }
    const native = process.platform === 'win32' ? path.extname(executable).toLowerCase() === '.exe' && magic.subarray(0, 2).toString() === 'MZ' : magic.equals(Buffer.from([127, 69, 76, 70])) || [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(magic.readUInt32BE());
    if (!native) throw new AppError('codex_native_required', 503);
    try {
      this.child = spawnOwnedProcess(executable, args, { cwd, env: this.options.env ?? process.env });
      this.exited = new Promise(resolve => this.child!.once('close', () => resolve()));
      this.child.stdout.setEncoding('utf8');
      this.child.stdout.on('data', (chunk: string) => this.receive(chunk));
      // Diagnostics can contain operational content. Never retain or publish raw stderr.
      this.child.stderr.on('data', () => {});
      this.child.stdin.on('error', () => this.fail());
      this.child.on('error', () => this.fail());
      this.child.on('close', () => this.fail());
      await this.call('initialize', { clientInfo: { name: 'agent_control_center', version: '0.2.0' }, capabilities: { experimentalApi: true } });
      this.send({ method: 'initialized', params: {} });
      this.initialized = true;
    } catch { this.fail(); throw new AppError('codex_initialize_failed', 503); }
  }
  private send(message: unknown) {
    if (this.closed || !this.child || !this.child.stdin.writable) throw new AppError('codex_disconnected', 503);
    const frame = JSON.stringify(message) + '\n';
    if (Buffer.byteLength(frame) > 1024 * 1024 || this.child.stdin.writableLength > 2 * 1024 * 1024) throw new AppError('codex_write_limit', 503);
    this.child.stdin.write(frame);
  }
  private call(method: string, params: unknown): Promise<unknown> {
    if (this.pending.size >= 64) return Promise.reject(new AppError('codex_request_limit', 429));
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new AppError('codex_request_timeout', 504)); this.fail(); }, this.options.timeoutMs ?? 15000);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ id, method, params }); } catch { clearTimeout(timer); this.pending.delete(id); reject(new AppError('codex_disconnected', 503)); }
    });
  }
  // Exact client allowlist; particularly no thread/shellCommand, config writes or account methods.
  request(method: 'thread/start' | 'thread/resume' | 'turn/start' | 'turn/interrupt', params: unknown) {
    if (!['thread/start', 'thread/resume', 'turn/start', 'turn/interrupt'].includes(method)) return Promise.reject(new AppError('codex_method_denied', 403));
    if (!this.connected) return Promise.reject(new AppError('codex_disconnected', 503));
    return this.call(method, params);
  }
  respond(id: RpcId, result: unknown) {
    const request = this.requests.get(id);
    if (!request || !this.connected) throw new AppError('codex_request_stale', 409);
    clearTimeout(request.timer); this.requests.delete(id); this.send({ id, result });
  }
  isPendingRequest(id: RpcId) { return this.connected && this.requests.has(id); }
  rejectRequest(id: RpcId) {
    const request = this.requests.get(id);
    if (!request) throw new AppError('codex_request_stale', 409);
    clearTimeout(request.timer); this.requests.delete(id); this.send({ id, error: { code: -32601, message: 'Unsupported request' } });
  }
  private receive(chunk: string) {
    if (this.closed) return;
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer) > 1024 * 1024) return this.fail();
    let newline: number;
    while (!this.closed && (newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline); this.buffer = this.buffer.slice(newline + 1);
      let value: Record<string, unknown>;
      try { value = JSON.parse(line); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(); } catch { return this.fail(); }
      if (typeof value.method === 'string') {
        if (value.method.length > 256) return this.fail();
        const id = value.id;
        if (id !== undefined) {
          if ((typeof id !== 'string' && typeof id !== 'number') || (typeof id === 'string' && id.length > 256) || this.requests.has(id) || this.requests.size >= 64) return this.fail();
          const params = value.params as Record<string, unknown> | null;
          this.requests.set(id, { timer: setTimeout(() => { this.fail(); }, this.options.timeoutMs ?? 15000), threadId: params && typeof params.threadId === 'string' ? params.threadId : undefined });
        }
        if (value.method === 'serverRequest/resolved' && value.params && typeof value.params === 'object') {
          const params = value.params as Record<string, unknown>;
          if ((typeof params.requestId === 'string' || typeof params.requestId === 'number') && typeof params.threadId === 'string') {
            const request = this.requests.get(params.requestId);
            if (request?.threadId === params.threadId) { clearTimeout(request.timer); this.requests.delete(params.requestId); }
          }
        }
        const message: ServerMessage = { method: value.method, params: value.params, ...(id !== undefined ? { id: id as RpcId } : {}) };
        for (const listener of this.listeners) { try { listener(message); } catch { this.fail(); } }
      } else if (typeof value.id === 'number') {
        const pending = this.pending.get(value.id);
        if (!pending) continue;
        clearTimeout(pending.timer); this.pending.delete(value.id);
        if (value.error) pending.reject(new AppError('codex_rpc_rejected', 502)); else pending.resolve(value.result);
      } else return this.fail();
    }
  }
  private fail() {
    if (this.closed) return;
    this.closed = true; this.initialized = false; this.buffer = '';
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new AppError('codex_disconnected', 503)); }
    this.pending.clear(); for (const request of this.requests.values()) clearTimeout(request.timer); this.requests.clear();
    this.child?.stdin.destroy(); this.child?.kill();
    for (const listener of this.closedListeners) { try { listener(); } catch { /* Complete owned cleanup. */ } }
    this.listeners.clear(); this.closedListeners.clear();
  }
  dispose() { this.fail(); return this.exited; }
}
