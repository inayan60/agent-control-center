export type SessionMode = 'MANUAL' | 'AUTO_REVIEW' | 'NIGHT';
export type ManagedState = 'idle' | 'starting' | 'running' | 'completed' | 'failed' | 'interrupted' | 'disconnected';
export interface ManagedSession {
  id: string;
  ownership: 'managed';
  provider: 'codex';
  projectId: string;
  threadId: string | null;
  turnId: string | null;
  mode: SessionMode;
  state: ManagedState;
  createdAt: string;
  updatedAt: string;
}
export interface ExternalSession { ownership: 'external'; provider: 'claude'; control: 'limited'; sourceKey: string }
export interface ManagedEvent { kind: 'text' | 'activity' | 'state' | 'approval'; sessionId: string; text?: string; state?: ManagedState; itemType?: string }
