export interface ClaudeSession {
  key:string;id?:string;sessionId?:string;name?:string;cwd:string;kind:'interactive'|'background';startedAt:number;
  pid?:number;state?:string;status?:string;waitingFor?:string;worktree?:string;
  displayState:'Needs input'|'Working'|'Idle'|'Completed'|'Failed'|'Stopped'|'Unknown';actionable:boolean;
}
export interface LiveSnapshot {sessions:ClaudeSession[];lastSuccess:string|null;stale:boolean;error:string|null;daemon:'available'|'unavailable'|'unknown';version:string|null;pollIntervalMs:number}
