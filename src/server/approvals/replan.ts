import type { ApprovalOutcome } from './coordinator';

/** Bounded alternative planning; this service never executes or weakens policy. */
export class NightReplanner {
  private failures = new Map<string, number>();
  private denied = new Map<string, Set<string>>();
  constructor(private recordBlocker: (taskId: string, reason: string) => void) {}
  afterDecision(taskId: string, outcome: ApprovalOutcome): { state: 'CONTINUE' | 'REPLAN' | 'BACKOFF'; attempt: number; retryAfterMs: number } {
    const denied = this.denied.get(taskId) ?? new Set<string>();
    if (denied.has(outcome.fingerprint)) { this.recordBlocker(taskId, 'Equivalent denied action cannot be repeated.'); return { state: 'BACKOFF', attempt: this.failures.get(taskId) ?? 1, retryAfterMs: 30000 }; }
    if (outcome.decision === 'approve') return { state: 'CONTINUE', attempt: this.failures.get(taskId) ?? 0, retryAfterMs: 0 };
    denied.add(outcome.fingerprint); this.denied.set(taskId, denied);
    const attempt = (this.failures.get(taskId) ?? 0) + 1; this.failures.set(taskId, attempt);
    if (attempt >= 3) { this.recordBlocker(taskId, 'Three denied or unresolved alternatives; continue independent work before retry.'); return { state: 'BACKOFF', attempt, retryAfterMs: Math.min(300000, 30000 * 2 ** Math.min(4, attempt - 3)) }; }
    return { state: 'REPLAN', attempt, retryAfterMs: 0 };
  }
}
