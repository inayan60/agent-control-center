import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const states = new Set(['RUNNING', 'VALIDATING', 'REVIEWING', 'RETRYING', 'BACKOFF', 'DEGRADED', 'COMPLETE']);

/** A stale heartbeat never authorizes takeover. Only cooperating owners share this lock. */
export function recoveryDecision({ lockAvailable, owner, observed, failures = 0, now = Date.now(), retryAt = 0, lastFailureAt, acceptanceVerified = false, complete = false }) {
  if (![now, retryAt].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0) || !Number.isSafeInteger(failures) || failures < 0) return { state: 'DEGRADED', action: 'none', reason: 'invalid_recovery_checkpoint' };
  if (complete) return { state: acceptanceVerified ? 'COMPLETE' : 'DEGRADED', action: 'none', reason: acceptanceVerified ? 'acceptance_verified' : 'completion_unverified' };
  if (!lockAvailable) return { state: 'BACKOFF', action: 'none', reason: 'writer_lock_busy' };
  if (owner && observed !== 'absent') {
    const same = observed && typeof observed === 'object' && ['pid', 'startedAt', 'executable', 'user', 'root', 'nonce'].every(key => observed[key] === owner[key]);
    return { state: same ? 'BACKOFF' : 'DEGRADED', action: 'none', reason: same ? 'owned_process_alive' : 'process_identity_unverified' };
  }
  // A wrapper can die while its descendants survive. PID absence is insufficient.
  if (owner && !owner.containmentVerified) return { state: 'DEGRADED', action: 'none', reason: 'descendant_containment_unverified' };
  if (now < retryAt) return { state: 'BACKOFF', action: 'none', reason: 'retry_not_due', retryAt };
  if (failures >= 3) {
    if (typeof lastFailureAt !== 'number' || !Number.isFinite(lastFailureAt) || lastFailureAt < 0) return { state: 'DEGRADED', action: 'none', reason: 'backoff_checkpoint_missing' };
    return { state: 'BACKOFF', action: 'none', reason: 'failure_budget_exhausted', retryAt: retryAt || lastFailureAt + 30 * 60 * 1000 };
  }
  // The configured authority is this conversation, without expiration. A boolean
  // handoff, absent PID, renewed quota or free observer lock never grants a writer.
  return { state: 'BACKOFF', action: 'none', reason: 'conversation_owns_work' };
}

/** Eligibility for the existing conversation only; never a launcher or OS lock. */
export function continuationDecision({ anotherTurnActive, quotaAvailable, ambiguousEffect = false, independentWork = false, unchangedBlocker = true, retryAt = 0, now = Date.now() }) {
  if (![now, retryAt].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)) return { state: 'DEGRADED', action: 'checkpoint', reason: 'invalid_retry_checkpoint' };
  if (anotherTurnActive !== false) return { state: 'BACKOFF', action: 'none', reason: 'writer_turn_unverified' };
  if (ambiguousEffect) return { state: 'DEGRADED', action: 'checkpoint', reason: 'effect_reconciliation_required' };
  if (quotaAvailable !== true) return { state: 'BACKOFF', action: 'none', reason: 'quota_unavailable', retryAt };
  if (independentWork === true) return { state: 'RUNNING', action: 'continue_conversation', reason: 'independent_safe_work' };
  if (unchangedBlocker !== false || now < retryAt) return { state: 'BACKOFF', action: 'none', reason: 'blocked_contract_unchanged', retryAt };
  return { state: 'RETRYING', action: 'continue_conversation', reason: 'new_evidence_available' };
}

/** Prepared argv only. This module never launches Codex or reads its session store. */
export function scopedArguments(root, sessionId) {
  if (!path.isAbsolute(root) || /[\0\r\n]/.test(root) || (sessionId !== undefined && !uuid.test(sessionId))) throw new Error('invalid_runner_identity');
  const safety = ['-c', 'sandbox_mode="workspace-write"', '-c', 'approval_policy="on-request"', '-c', 'approvals_reviewer="auto_review"', '-c', 'analytics.enabled=false'];
  return [...safety, '-C', root, 'exec', ...(sessionId ? ['resume', sessionId] : []), '-'];
}

export function atomicHeartbeat(directory, record) {
  const fields = new Set(['updatedAt', 'state', 'phase', 'task', 'pid', 'nonce', 'reason']);
  if (!states.has(record.state) || !Number.isSafeInteger(record.pid) || record.pid <= 0 || typeof record.updatedAt !== 'string' || !Number.isFinite(Date.parse(record.updatedAt)) || new Date(record.updatedAt).toISOString() !== record.updatedAt || !/^M[0-5]$/.test(record.phase) || typeof record.phase !== 'string' || typeof record.task !== 'string' || !/^[A-Za-z0-9 _.-]{1,128}$/.test(record.task) || (record.nonce !== undefined && !/^[a-f0-9]{32}$/.test(record.nonce)) || (record.reason !== undefined && !/^[a-z_]{1,128}$/.test(record.reason)) || Object.keys(record).some(key => !fields.has(key)) || JSON.stringify(record).length > 4096) throw new Error('invalid_heartbeat');
  let ancestor = path.resolve(directory);
  for (;;) { if (fs.lstatSync(ancestor).isSymbolicLink()) throw new Error('unsafe_heartbeat_directory'); const parent = path.dirname(ancestor); if (parent === ancestor) break; ancestor = parent; }
  const root = fs.realpathSync.native(directory);
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error('unsafe_heartbeat_directory');
  const destination = path.join(root, 'heartbeat.json');
  if (fs.existsSync(destination) && (!fs.lstatSync(destination).isFile() || fs.lstatSync(destination).nlink !== 1 || fs.lstatSync(destination).isSymbolicLink())) throw new Error('unsafe_heartbeat_file');
  const temporary = path.join(root, '.heartbeat-' + randomUUID());
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(record)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, destination);
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}
