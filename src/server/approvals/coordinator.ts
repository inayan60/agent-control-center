import { createHash } from 'node:crypto';
import path from 'node:path';
import { AppError } from '../errors';
import { redactText } from '../security/redaction';
import { ApprovalPolicyEngine, proposedAction, type PolicyContext, type ProposedAction, type PolicyResult } from './policy';
import { ApprovalReviewer, type ReviewerDecision } from './reviewer';
import type { SessionMode } from '@/types/managed';

export interface ApprovalIdentity { sessionId: string; turnId: string; connectionId: string; requestId: string }
export interface ApprovalDecisionRecord { identity: ApprovalIdentity; mode: SessionMode; operation: string; policy: PolicyResult['classification']; decision: 'approve' | 'deny'; reason: string; risk: ReviewerDecision['risk']; digest: string; createdAt: string }
export interface ApprovalDecisionLog { append(record: ApprovalDecisionRecord): void }
export interface ApprovalOutcome { decision: 'approve' | 'deny'; next: 'execute' | 'replan' | 'return'; reason: string; fingerprint: string }
interface Pending { identity: ApprovalIdentity; mode: SessionMode; action: ProposedAction; policy: PolicyResult; digest: string }

/** Decisions only; callers must use fixed operation executors under the same sandbox. */
export class ApprovalCoordinator {
  private pending = new Map<string, Pending>();
  private seen = new Set<string>();
  private invalidated = new Set<string>();
  private invalidatedTurns = new Set<string>();
  private invalidatedRequests = new Set<string>();
  private denied = new Set<string>();
  constructor(private engine: ApprovalPolicyEngine, private reviewer: ApprovalReviewer, private log: ApprovalDecisionLog) {}
  private key(identity: ApprovalIdentity) { return JSON.stringify([identity.connectionId, identity.sessionId, identity.turnId, identity.requestId]); }
  private turnKey(identity: ApprovalIdentity) { return JSON.stringify([identity.connectionId, identity.sessionId, identity.turnId]); }
  private fingerprint(action: ProposedAction) { const target = path.resolve(action.target); return createHash('sha256').update(JSON.stringify([action.operation, process.platform === 'win32' ? target.toLowerCase() : target, action.arguments])).digest('hex'); }
  private deniedKey(request: Pending) { return JSON.stringify([request.identity.sessionId, this.fingerprint(request.action)]); }
  private finish(request: Pending, decision: ReviewerDecision): ApprovalOutcome {
    if (decision.decision === 'approve' && this.denied.has(this.deniedKey(request))) decision = { decision: 'deny', reason: 'Equivalent action already denied.', risk: 'high' };
    if (this.invalidated.has(request.identity.connectionId) || this.invalidatedTurns.has(this.turnKey(request.identity)) || this.invalidatedRequests.has(this.key(request.identity))) decision = { decision: 'deny', reason: 'Request expired.', risk: 'high' };
    if (decision.decision === 'deny') this.denied.add(this.deniedKey(request));
    const reasonCode = request.policy.classification === 'DENY' ? 'policy_denied' : decision.decision === 'approve' ? request.policy.classification === 'ALLOW' ? 'policy_allowed' : 'review_approved' : 'review_denied_or_expired';
    this.log.append({ identity: request.identity, mode: request.mode, operation: request.action.operation, policy: request.policy.classification, decision: decision.decision, reason: reasonCode, risk: decision.risk, digest: request.digest, createdAt: new Date().toISOString() });
    return { decision: decision.decision, next: decision.decision === 'approve' ? 'execute' : request.mode === 'NIGHT' ? 'replan' : 'return', reason: redactText(decision.reason), fingerprint: this.fingerprint(request.action) };
  }
  async propose(identity: ApprovalIdentity, mode: SessionMode, input: unknown, context: PolicyContext): Promise<ApprovalOutcome | { decision: 'pending' }> {
    const key = this.key(identity);
    if (!['MANUAL', 'AUTO_REVIEW', 'NIGHT'].includes(mode) || this.invalidated.has(identity.connectionId) || this.invalidatedTurns.has(this.turnKey(identity)) || this.invalidatedRequests.has(key) || Object.values(identity).some(value => typeof value !== 'string' || !value || value.length > 512)) throw new AppError('approval_request_invalid', 409);
    if (this.seen.has(key)) throw new AppError('approval_request_stale', 409);
    // Bounded instance lifetime; never evict an old key and allow its replay.
    if (this.seen.size >= 10000) throw new AppError('approval_generation_exhausted', 503);
    this.seen.add(key);
    const policy = this.engine.evaluate(input, context), parsed = proposedAction.safeParse(input);
    const action: ProposedAction = parsed.success ? { ...parsed.data, target: policy.target ?? parsed.data.target } : { operation: 'opaque_command', target: '', arguments: [], reason: '' };
    const request: Pending = { identity: structuredClone(identity), mode, action: structuredClone(action), policy, digest: createHash('sha256').update(JSON.stringify({ identity, action, policy })).digest('hex') };
    if (this.denied.has(this.deniedKey(request))) return this.finish(request, { decision: 'deny', reason: 'Equivalent action was already denied. Choose an independent alternative.', risk: 'high' });
    if (policy.classification === 'DENY') return this.finish(request, { decision: 'deny', reason: policy.reason, risk: 'high' });
    if (policy.classification === 'ALLOW') return this.finish(request, { decision: 'approve', reason: policy.reason, risk: 'low' });
    if (mode === 'MANUAL') { this.pending.set(key, request); return { decision: 'pending' }; }
    const decision = await this.reviewer.decide({ action, policy });
    return this.finish(request, decision);
  }
  manual(identity: ApprovalIdentity, decision: 'approve' | 'deny') {
    if (!['approve', 'deny'].includes(decision)) throw new AppError('invalid_manual_decision');
    const key = this.key(identity), request = this.pending.get(key);
    if (!request) throw new AppError('approval_request_stale', 409);
    this.pending.delete(key); return this.finish(request, { decision, reason: 'Manual decision.', risk: decision === 'approve' ? 'medium' : 'high' });
  }
  invalidateConnection(connectionId: string) {
    this.invalidated.add(connectionId);
    for (const [key, request] of this.pending) if (request.identity.connectionId === connectionId) { this.pending.delete(key); this.finish(request, { decision: 'deny', reason: 'Connection closed.', risk: 'high' }); }
  }
  invalidateTurn(connectionId: string, sessionId: string, turnId: string) {
    this.invalidatedTurns.add(this.turnKey({ connectionId, sessionId, turnId, requestId: '' }));
    for (const [key, request] of this.pending) if (request.identity.connectionId === connectionId && request.identity.sessionId === sessionId && request.identity.turnId === turnId) { this.pending.delete(key); this.finish(request, { decision: 'deny', reason: 'Turn ended.', risk: 'high' }); }
  }
  invalidateRequest(identity: ApprovalIdentity) {
    const key = this.key(identity); this.invalidatedRequests.add(key);
    const request = this.pending.get(key);
    if (request) { this.pending.delete(key); this.finish(request, { decision: 'deny', reason: 'Request resolved elsewhere.', risk: 'high' }); }
  }
}
