export interface HistoryEntry {id:string;sessionId:string;agentId:string|null;kind:'session'|'subagent';projectId:string|null;relativePath:string;mtime:number;size:number;fingerprint:string;indexedAt:string;contentPartial:boolean}
export interface TranscriptEvent {id:string;kind:'user'|'assistant'|'tool'|'system'|'unknown';timestamp:string|null;label:string;text:string}
export interface TranscriptPage {entry:HistoryEntry;events:TranscriptEvent[];nextOffset:number|null;warnings:string[];observedSessionId:string}
export interface HistorySnapshot {entries:HistoryEntry[];contentIndexing:boolean;metadataIndexing:boolean;retentionDays:number;warnings:string[];hasMore:boolean;lastScan:string|null}
