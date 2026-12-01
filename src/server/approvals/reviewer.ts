import { z } from 'zod';
import { redactText } from '../security/redaction';
import type { ProposedAction, PolicyResult } from './policy';

export const reviewerDecision = z.object({ decision: z.enum(['approve', 'deny']), reason: z.string().min(1).max(1000), risk: z.enum(['low', 'medium', 'high']) }).strict();
export type ReviewerDecision = z.infer<typeof reviewerDecision>;
export interface ReviewInput { action: ProposedAction; policy: PolicyResult }
export type IndependentReview = (input: Readonly<ReviewInput>, signal: AbortSignal) => Promise<unknown>;

/** Independent inference is injected. This class never executes the proposed action. */
export class ApprovalReviewer {
  constructor(private review: IndependentReview, private timeoutMs = 15000) {}
  async decide(input: ReviewInput): Promise<ReviewerDecision> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // No transcripts, previous turns, tool output or raw protocol included.
      const minimal = structuredClone({ action: { ...input.action, arguments: input.action.arguments.map(value => redactText(value)), reason: redactText(input.action.reason) }, policy: input.policy });
      const result = await Promise.race([
        this.review(minimal, controller.signal),
        new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('review_timeout')); }, this.timeoutMs); }),
      ]);
      const decision = reviewerDecision.parse(result);
      return { ...decision, reason: redactText(decision.reason) };
    } catch { controller.abort(); return { decision: 'deny', reason: 'Reviewer unavailable or response invalid.', risk: 'high' }; }
    finally { if (timer) clearTimeout(timer); }
  }
}
