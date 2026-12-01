import type { AppStore } from '../db/store';
import type { ApprovalDecisionLog, ApprovalDecisionRecord } from './coordinator';
export class SqliteApprovalDecisionLog implements ApprovalDecisionLog {
  constructor(private store: AppStore, private instanceId: string) {}
  append(record: ApprovalDecisionRecord) {
    // No prompts, argv, raw target paths, diffs or tool output in the audit table.
    const reason = ['policy_denied', 'policy_allowed', 'review_approved', 'review_denied_or_expired'].includes(record.reason) ? record.reason : 'unclassified_decision';
    this.store.database.prepare('INSERT INTO approval_decisions(instance_id,session_id,turn_id,connection_id,request_id,mode,operation,policy,decision,reason,risk,digest,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(this.instanceId, record.identity.sessionId, record.identity.turnId, record.identity.connectionId, record.identity.requestId, record.mode, record.operation, record.policy, record.decision, reason, record.risk, record.digest, record.createdAt);
  }
  list(limit = 100) {
    return this.store.database.prepare('SELECT session_id AS sessionId,mode,operation,policy,decision,reason,risk,created_at AS createdAt FROM approval_decisions WHERE instance_id=? ORDER BY id DESC LIMIT ?').all(this.instanceId, Math.min(200, Math.max(1, Math.trunc(limit) || 100)));
  }
}
