import { createHash } from 'node:crypto';
import { parseDocument, type Document } from 'yaml';
import type { DefinitionKind, ValidationIssue } from '@/types/configuration';
import { atLeast } from '../claude/capabilities';
export const fingerprint = (text: string) => createHash('sha256').update(text).digest('hex');
const agentFields = ['name','description','tools','disallowedTools','model','permissionMode','maxTurns','autoCompactWindow','skills','mcpServers','hooks','memory','background','omitClaudeMd','effort','isolation','color','initialPrompt','experimental'];
const skillFields = ['name','description','when_to_use','argument-hint','disable-model-invocation','user-invocable','allowed-tools','model','context','agent','hooks','effort','license','compatibility','metadata'];
function distance(a: string, b: string) {
  if (a.length > 64 || b.length > 64) return 99;
  let row = Array.from({ length: b.length + 1 }, (_,index) => index);
  for (let i = 0; i < a.length; i++) { const next = [i + 1]; for (let j = 0; j < b.length; j++) next.push(Math.min(next[j]+1,row[j+1]+1,row[j]+Number(a[i]!==b[j]))); row=next; }
  return row[b.length];
}
export function parseDefinition(source: string, kind: DefinitionKind, fallbackName: string, version: string | null = null) {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  const issues: ValidationIssue[] = [];
  let document: Document = parseDocument('{}');
  let fields: Record<string, unknown> = {};
  const body = match ? source.slice(match[0].length) : source;
  const issue = (classification: ValidationIssue['classification'], message: string, field?: string) => issues.push({ classification, message, field });
  if (match) {
    try {
      document = parseDocument(match[1], { uniqueKeys: true });
      if (document.errors.length) throw new Error('YAML error');
      const parsed = document.toJS({ maxAliasCount: 30 });
      if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('Object required');
      fields = parsed;
    } catch { issue('invalid', 'Frontmatter must be a valid YAML mapping.'); }
  } else if (kind === 'agent') issue('invalid', 'Agent YAML frontmatter is required.');
  const name = typeof fields.name === 'string' ? fields.name : kind === 'skill' ? fallbackName : '';
  const description = typeof fields.description === 'string' ? fields.description : kind === 'skill' ? (body.split(/\r?\n/).find(line => line.trim()) || '') : '';
  if (!name || name.length > (kind === 'agent' ? 256 : 64) || name.startsWith('-') || name.includes(':') || /[\r\n\0]/.test(name)) issue('invalid', 'Invalid definition name.', 'name');
  if (kind === 'agent' && !description.trim()) issue('invalid', 'Description is required.', 'description');
  if (kind === 'skill' && !description.trim()) issue('warning', 'Add a description for automatic skill discovery.', 'description');
  const supported = kind === 'agent' ? agentFields : skillFields;
  for (const key of Object.keys(fields)) if (!supported.includes(key)) {
    const suggestion = supported.find(candidate => candidate.toLowerCase().replaceAll('-', '') === key.toLowerCase().replaceAll('-', '').replaceAll('_', '')) || supported.find(candidate => distance(candidate,key) <= 2);
    issue('unknown-field', suggestion ? `Unknown field; did you mean ${suggestion}?` : 'Unknown field is preserved.', key);
  }
  for (const key of ['tools','disallowedTools','skills','allowed-tools']) if (supported.includes(key) && fields[key] !== undefined && typeof fields[key] !== 'string' && !(Array.isArray(fields[key]) && fields[key].every(item => typeof item === 'string'))) issue('invalid', 'Expected a string or list of strings.', key);
  for (const key of ['background','omitClaudeMd','disable-model-invocation','user-invocable']) if (supported.includes(key) && fields[key] !== undefined && typeof fields[key] !== 'boolean') issue('invalid', 'Expected a boolean.', key);
  if (kind === 'agent' && fields.maxTurns !== undefined && (!Number.isInteger(fields.maxTurns) || Number(fields.maxTurns) < 1)) issue('invalid', 'Expected a positive integer.', 'maxTurns');
  if (kind === 'agent' && fields.autoCompactWindow !== undefined) {
    if (!Number.isInteger(fields.autoCompactWindow) || Number(fields.autoCompactWindow) < 100000 || Number(fields.autoCompactWindow) > 1000000) issue('invalid', 'Expected 100000–1000000 tokens.', 'autoCompactWindow');
    if (!atLeast(version, '2.1.296')) issue(version ? 'unsupported-by-current-version' : 'warning', 'Requires Claude >=2.1.296; current support is version-dependent.', 'autoCompactWindow');
  }
  if (typeof fields.model !== 'undefined' && typeof fields.model !== 'string') issue('invalid', 'Expected model string.', 'model');
  else if (fields.model && !['sonnet','opus','haiku','fable','inherit'].includes(String(fields.model)) && !String(fields.model).startsWith('claude-')) issue('warning', 'Custom model identifier; availability is unverified.', 'model');
  if (kind === 'agent' && fields.permissionMode !== undefined && !['default','manual','acceptEdits','auto','dontAsk','bypassPermissions','plan'].includes(String(fields.permissionMode))) issue('invalid', 'Unknown permission mode.', 'permissionMode');
  if (fields.permissionMode === 'bypassPermissions') issue('warning', 'HIGH RISK: existing bypassPermissions is preserved, never used for dispatch.', 'permissionMode');
  if (fields.effort !== undefined && !['low','medium','high','xhigh','max'].includes(String(fields.effort))) issue('warning', 'Unknown effort; model support is version-dependent.', 'effort');
  if (kind === 'agent' && fields.memory !== undefined && !['user','project','local'].includes(String(fields.memory))) issue('invalid', 'Memory scope must be user, project or local.', 'memory');
  if (kind === 'agent' && fields.isolation !== undefined && fields.isolation !== 'worktree') issue('invalid', 'Only worktree isolation is documented.', 'isolation');
  const list = (value: unknown) => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(',').map(item => item.trim()) : []).map(String);
  if (list(fields.tools).some(tool => list(fields.disallowedTools).includes(tool))) issue('conflict', 'Tool appears in allowed and disallowed lists.', 'tools');
  return { name, description, fields, issues, document, body, hasFrontmatter: Boolean(match) };
}
export function updateFrontmatter(source: string, fields: Record<string, unknown>) {
  const parsed = parseDefinition(source, 'skill', 'document');
  if (parsed.issues.some(issue => issue.classification === 'invalid')) throw new Error('Invalid source document');
  for (const [key, value] of Object.entries(fields)) if (value === undefined) parsed.document.delete(key); else parsed.document.set(key, value);
  return `---\n${parsed.document.toString()}---\n${parsed.body}`;
}
