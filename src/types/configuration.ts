export type DefinitionKind = 'agent' | 'skill';
export type ConfigScope = 'managed' | 'project' | 'user' | 'plugin';
export type ValidationClass = 'valid' | 'warning' | 'unsupported-by-current-version' | 'unknown-field' | 'invalid' | 'conflict';
export interface ValidationIssue { classification: ValidationClass; field?: string; message: string }
export interface DefinitionView {
  id: string; kind: DefinitionKind; name: string; description: string; scope: ConfigScope;
  sourcePath: string; relativePath: string; source: string; fingerprint: string;
  fields: Record<string, unknown>; issues: ValidationIssue[]; editable: boolean;
  status: 'effective' | 'shadowed' | 'denied' | 'ambiguous' | 'invalid' | 'unsupported'; shadowedBy?: string;
  precedence?: number;
}
export interface ClaudeCapabilities {
  version: string | null; supportsAgentView: boolean; supportsAgentJson: boolean; supportsRespawn: boolean;
  supportsAutoCompactWindow: boolean; supportsInitialPrompt: boolean; supportsHttpHooks: boolean;
  supportsHookOnFailure: boolean; supportsAgentSetting: boolean; evidence: string;
}
export interface ConfigurationSnapshot {
  projectId?: string; agents: DefinitionView[]; skills: DefinitionView[];
  settings: { scope: string; source: string; values: Record<string, unknown> }[];
  instructions: { source: string; scope: string; text: string }[];
  mcp: { name: string; scope: string; source: string; transport: string; summary: unknown; conflict: boolean; effective: boolean }[];
  hooks: { source: string; scope: string; event: string; matcher: string; type: string; summary: unknown }[];
  defaultAgent: { name: string | null; source: string | null; status: string };
  capabilities: ClaudeCapabilities; warnings: string[]; refreshedAt: string;
}
