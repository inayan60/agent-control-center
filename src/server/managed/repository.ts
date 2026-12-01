import { randomUUID } from 'node:crypto';
import type { AppStore } from '../db/store';
import type { ManagedSession, ManagedState, SessionMode } from '@/types/managed';
import { AppError } from '../errors';
const columns = "id,'managed' AS ownership,provider,project_id AS projectId,thread_id AS threadId,turn_id AS turnId,mode,state,created_at AS createdAt,updated_at AS updatedAt";
export class ManagedRepository {
  constructor(private store: AppStore, private instanceId: string) {}
  list(): ManagedSession[] { return this.store.database.prepare(`SELECT ${columns} FROM managed_sessions WHERE instance_id=? ORDER BY updated_at DESC`).all(this.instanceId) as ManagedSession[]; }
  get(id: string) { const row = this.list().find(item => item.id === id); if (!row) throw new AppError('managed_session_missing', 404); return row; }
  create(projectId: string, mode: SessionMode): ManagedSession {
    if (!this.store.listProjects(this.instanceId).some(item => item.id === projectId)) throw new AppError('project_missing', 404);
    if (!['MANUAL', 'AUTO_REVIEW', 'NIGHT'].includes(mode)) throw new AppError('invalid_mode');
    const id = randomUUID(), now = new Date().toISOString();
    this.store.database.prepare("INSERT INTO managed_sessions(id,instance_id,provider,project_id,mode,state,created_at,updated_at) VALUES (?,?,'codex',?,?,'starting',?,?)").run(id, this.instanceId, projectId, mode, now, now);
    return this.get(id);
  }
  update(id: string, state: ManagedState, threadId?: string, turnId?: string | null) {
    const current = this.get(id);
    if (threadId && current.threadId && current.threadId !== threadId) throw new AppError('managed_identity_changed', 409);
    this.store.database.prepare('UPDATE managed_sessions SET state=?,thread_id=?,turn_id=?,updated_at=? WHERE id=? AND instance_id=?').run(state, threadId ?? current.threadId, turnId === undefined ? current.turnId : turnId, new Date().toISOString(), id, this.instanceId);
    return this.get(id);
  }
  forget(id: string) {
    const session = this.get(id);
    if (['starting', 'running'].includes(session.state)) throw new AppError('managed_session_active', 409);
    this.store.database.prepare('DELETE FROM managed_sessions WHERE id=? AND instance_id=?').run(id, this.instanceId);
  }
}
