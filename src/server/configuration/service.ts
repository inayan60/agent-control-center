import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { stringify } from 'yaml';
import type { ConfigScope, ConfigurationSnapshot, DefinitionKind, DefinitionView } from '@/types/configuration';
import type { AppStore, ClaudeInstance } from '../db/store';
import { FilesystemPolicy, isWithin, type RootCapability } from '../filesystem/policy';
import { AppError } from '../errors';
import { capabilitiesFor } from '../claude/capabilities';
import { redactText, redactValue } from '../security/redaction';
import { fingerprint, parseDefinition } from './documents';
import type { PluginInventoryItem } from '../claude/client';

export interface DefinitionRecord { view: DefinitionView; root: RootCapability; relative: string; raw: string }
const priority: Record<ConfigScope, number> = { managed: 0, project: 2, user: 3, plugin: 4 };
function managedDirectory() {
  if (process.env.ACC_ENABLE_RUNTIME !== '1' && process.env.ACC_TESTING !== '1') return path.resolve('demo/managed');
  if (process.env.ACC_MANAGED_DIR) return process.env.ACC_MANAGED_DIR;
  if (process.platform === 'win32') return path.join(process.env.ProgramFiles || 'C:\\Program Files', 'ClaudeCode');
  return process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : '/etc/claude-code';
}
export function resolveAgents(definitions: DefinitionView[], denied: string[]) {
  const groups = Map.groupBy(definitions, item => item.name);
  for (const entries of groups.values()) {
    const eligible = entries.filter(item => !item.issues.some(issue => ['invalid', 'conflict'].includes(issue.classification)));
    const rank = (item: DefinitionView) => item.precedence ?? priority[item.scope] * 1000;
    const best = Math.min(...eligible.map(rank));
    const winners = eligible.filter(item => rank(item) === best);
    for (const item of entries) {
      item.shadowedBy = undefined;
      if (!eligible.includes(item)) item.status = 'invalid';
      else if (denied.includes(item.name) || denied.includes('*')) item.status = 'denied';
      else if (rank(item) !== best) { item.status = 'shadowed'; if (winners.length === 1) item.shadowedBy = winners[0].id; }
      else if (winners.length !== 1) item.status = 'ambiguous';
      else if (item.issues.some(issue => issue.classification === 'unsupported-by-current-version')) item.status = 'unsupported';
      else item.status = 'effective';
    }
  }
  return definitions;
}
export class ConfigurationService {
  version: string | null = null;
  metadataWarning = 'Plugin inventory has not been refreshed through the supported CLI.';
  private records = new Map<string, DefinitionRecord>();
  private cache = new Map<string, ConfigurationSnapshot>();
  private watchers = new Map<string, FSWatcher>();
  private plugins = new Map<string,PluginInventoryItem[]>();
  constructor(readonly store: AppStore, readonly instance: ClaudeInstance, readonly policy: FilesystemPolicy, readonly managed = managedDirectory()) {}
  invalidate() { this.cache.clear(); }
  dispose() { for (const watcher of this.watchers.values()) void watcher.close(); this.watchers.clear(); this.cache.clear(); this.records.clear(); }
  setPlugins(plugins: PluginInventoryItem[], context='global') {
    const accepted = plugins.filter(plugin => {
      try {
        const canonical = fs.realpathSync.native(plugin.directory);
        const expected = [path.join(this.instance.canonicalPath,'plugins','cache'),path.join(this.instance.canonicalPath,'plugins','marketplaces'),path.join(this.instance.canonicalPath,'plugins','synced'),path.join(this.instance.canonicalPath,'skills'),...(process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR?[process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR]:[]),...this.store.listProjects(this.instance.id).map(project=>path.join(project.canonicalPath,'.claude','skills'))];
        if(expected.some(directory=>{try{const root=fs.realpathSync.native(directory);return root!==canonical&&isWithin(root,canonical);}catch{return false;}}))return true;
        return false;
      } catch { return false; }
    }); this.plugins.set(context,accepted);this.metadataWarning = accepted.length === plugins.length ? '' : 'Some CLI plugin paths were refused by the expected-location policy.'; this.invalidate();
  }
  private observe(root: RootCapability) {
    const prefix = ['project','managed'].includes(root.scope) ? '.claude' : '';
    for (const relative of ['agents', 'skills', 'rules', 'settings.json', 'settings.local.json'].map(item => path.join(/* turbopackIgnore: true */ prefix, item))) {
      const target = path.join(root.canonicalPath, relative);
      if (this.watchers.has(target) || !fs.existsSync(target) || fs.lstatSync(target).isSymbolicLink()) continue;
      const watcher = watch(target, { ignoreInitial: true, followSymlinks: false, depth: 8 });
      watcher.on('all', () => this.invalidate()).on('error', () => this.invalidate());
      this.watchers.set(target, watcher);
    }
  }
  private root(directory: string, scope: RootCapability['scope']) { try { return this.policy.registerRoot(directory, scope); } catch { return null; } }
  private text(root: RootCapability, relative: string) { try { return this.policy.readText(root, relative); } catch { return null; } }
  private json(root: RootCapability, relative: string, warnings: string[]) {
    const text = this.text(root, relative);
    if (text === null) return null;
    try { const value = JSON.parse(text); if (value && !Array.isArray(value) && typeof value === 'object') return value as Record<string, unknown>; }
    catch { /* Never echo potentially sensitive JSON errors. */ }
    warnings.push(`Invalid JSON at ${relative}; file was not used.`); return null;
  }
  private definitions(root: RootCapability, kind: DefinitionKind, scope: ConfigScope, namespace?: string) {
    const base = `${['project','managed'].includes(root.scope) ? '.claude/' : ''}${kind === 'agent' ? 'agents' : 'skills'}`;
    const result: DefinitionView[] = [];
    let visited = 0;
    const walk = (relative: string, depth: number) => {
      if (depth > 8 || visited > 512) return;
      const target = path.join(root.canonicalPath, relative);
      try {
        if (fs.lstatSync(target).isSymbolicLink() || !isWithin(root.canonicalPath, fs.realpathSync.native(target))) return;
        for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
          if (++visited > 512) break;
          if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
          const name = `${relative}/${entry.name}`;
          if (entry.isDirectory()) { walk(name, depth + 1); continue; }
          if (!entry.isFile() || !(kind === 'agent' ? entry.name.endsWith('.md') : entry.name === 'SKILL.md')) continue;
          const raw = this.text(root, name); if (raw === null) continue;
          const parsed = parseDefinition(raw, kind, path.basename(path.dirname(name)), this.version);
          if (scope === 'plugin' && kind === 'agent') for (const field of ['hooks','mcpServers','permissionMode','initialPrompt']) if (Object.hasOwn(parsed.fields, field)) { parsed.issues=parsed.issues.filter(issue=>issue.field!==field);parsed.issues.push({ classification: 'warning', field, message: 'Ignored for plugin agents.' }); }
          const id = fingerprint(`${root.canonicalPath}\0${name}`).slice(0, 32);
          const safeFields = redactValue(parsed.fields) as Record<string, unknown>;
          const sensitive = JSON.stringify(safeFields) !== JSON.stringify(parsed.fields) || redactText(raw) !== raw;
          const safeSource = sensitive ? `---\n${stringify(safeFields)}---\n${redactText(parsed.body)}` : raw;
          const view: DefinitionView = { id, kind, name: namespace ? `${namespace}:${parsed.name}` : parsed.name, description: redactText(parsed.description), scope, sourcePath: path.join(root.canonicalPath, name), relativePath: name, source: safeSource, fingerprint: fingerprint(raw), fields: safeFields, issues: parsed.issues, editable: ['user','project'].includes(scope) && !sensitive, status: parsed.issues.some(issue => issue.classification === 'invalid') ? 'invalid' : 'effective' };
          view.precedence = priority[scope] * 1000 - (scope === 'project' ? root.canonicalPath.split(path.sep).length : 0);
          if (namespace && kind === 'agent') view.name = `${namespace}:${name.slice(base.length+1,-3).replaceAll('/',':')}`;
          this.records.set(id, { view, root, relative: name, raw }); result.push(view);
        }
      } catch { /* Missing, untrusted and denied paths are not traversed. */ }
    };
    walk(base, 0); return result;
  }
  getRecord(id: string, projectId?: string) {
    const snapshot = this.scan(projectId, true);
    if (![...snapshot.agents, ...snapshot.skills].some(item => item.id === id)) throw new AppError('definition_missing', 404);
    const record = this.records.get(id); if (!record) throw new AppError('definition_missing', 404); return record;
  }
  scan(projectId?: string, force = false): ConfigurationSnapshot {
    const cacheKey = projectId || 'global'; const cached = this.cache.get(cacheKey);
    if (!force && cached && Date.now() - Date.parse(cached.refreshedAt) < 2000) return cached;
    const snapshot: ConfigurationSnapshot = { projectId, agents: [], skills: [], settings: [], instructions: [], mcp: [], hooks: [], defaultAgent: { name: null, source: null, status: 'not configured' }, capabilities: capabilitiesFor(this.version), warnings: [], refreshedAt: new Date().toISOString() };
    const project = projectId ? this.store.listProjects(this.instance.id).find(item => item.id === projectId) : undefined;
    if (projectId && !project) throw new AppError('project_missing', 404);
    const roots: { root: RootCapability; scope: ConfigScope }[] = [];
    const add = (directory: string, type: RootCapability['scope'], scope: ConfigScope) => { const root = this.root(directory, type); if (root) roots.push({ root, scope }); };
    add(this.instance.canonicalPath, 'instance', 'user');
    if (project) {
      add(project.canonicalPath, 'project', 'project');
      let ancestor = project.canonicalPath;
      // Only inherit up to a detected repository boundary; otherwise keep the registered root.
      const parents: string[] = [];
      while (!fs.existsSync(path.join(ancestor, '.git')) && path.dirname(ancestor) !== ancestor) { ancestor = path.dirname(ancestor); parents.push(ancestor); }
      if (fs.existsSync(path.join(ancestor, '.git'))) for (const directory of parents.reverse()) add(directory, 'project', 'project');
    }
    add(this.managed, 'managed', 'managed');
    for (const entry of roots) {
      const { root, scope } = entry; this.observe(root);
      snapshot.agents.push(...this.definitions(root, 'agent', scope)); snapshot.skills.push(...this.definitions(root, 'skill', scope));
      if (project && scope === 'project' && (process.platform === 'win32' ? root.canonicalPath.toLowerCase() : root.canonicalPath) !== project.canonicalPath) for (const view of [...snapshot.agents,...snapshot.skills]) if (this.records.get(view.id)?.root.canonicalPath === root.canonicalPath) view.editable = false;
      const prefix = ['project','managed'].includes(root.scope) ? '.claude/' : '';
      for (const file of [scope === 'managed' ? 'managed-settings.json' : prefix + 'settings.json', ...(scope === 'project' ? [prefix + 'settings.local.json'] : [])]) {
        const values = this.json(root, file, snapshot.warnings); if (!values) continue;
        const relevant = Object.fromEntries(Object.entries(values).filter(([key]) => ['agent','permissions','enabledPlugins','hooks','model','effort','disableAllHooks','cleanupPeriodDays','httpHookAllowedEnvVars','allowedHttpHookUrls'].includes(key)));
        snapshot.settings.push({ scope: file.endsWith('settings.local.json') ? 'local' : scope, source: path.join(root.canonicalPath, file), values: redactValue(relevant) as Record<string, unknown> });
      }
      for (const file of ['CLAUDE.md', ...(root.scope === 'project' ? ['.claude/CLAUDE.md','CLAUDE.local.md'] : [])]) {
        const text = this.text(root, file); if (text !== null) snapshot.instructions.push({ source: path.join(root.canonicalPath, file), scope, text: redactText(text) });
      }
      if (scope === 'project') { const mcp = this.json(root, '.mcp.json', snapshot.warnings); if (mcp) this.addMcp(snapshot, mcp.mcpServers, 'project', path.join(root.canonicalPath, '.mcp.json')); }
    }
    // Sensitive user index: exact-file capability and selective values only, never raw serialization.
    const defaultConfig = path.join(os.homedir(), '.claude');
    const isDefault = process.platform === 'win32' ? path.resolve(this.instance.canonicalPath).toLowerCase() === defaultConfig.toLowerCase() : path.resolve(this.instance.canonicalPath) === defaultConfig;
    const indexRoot = this.root(isDefault ? os.homedir() : this.instance.canonicalPath, 'mcp-index');
    if (indexRoot) {
      const index = this.json(indexRoot, '.claude.json', snapshot.warnings);
      if (index) {
        const source = path.join(indexRoot.canonicalPath, '.claude.json');
        this.addMcp(snapshot, index.mcpServers, 'user', source);
        const projects = index.projects as Record<string, { mcpServers?: unknown }> | undefined;
        if (project && projects && typeof projects === 'object') for (const [directory, value] of Object.entries(projects)) if ((process.platform === 'win32' ? directory.toLowerCase() : directory) === project.canonicalPath) this.addMcp(snapshot, value?.mcpServers, 'local', source);
      }
    }
    const inventory=[...(this.plugins.get('global')||[]),...(projectId?this.plugins.get(projectId)||[]:[])];
    for (const plugin of new Map(inventory.map(item=>[`${item.name}\0${item.directory}`,item])).values()) {
      if(plugin.projectPath && (!project || (process.platform==='win32'?path.resolve(plugin.projectPath).toLowerCase():path.resolve(plugin.projectPath))!==project.canonicalPath))continue;
      const root = this.root(plugin.directory, 'plugin'); if (!root) continue;
      snapshot.agents.push(...this.definitions(root, 'agent', 'plugin', plugin.name)); snapshot.skills.push(...this.definitions(root, 'skill', 'plugin', plugin.name));
      const mcp = this.json(root, '.mcp.json', snapshot.warnings); if (mcp) this.addMcp(snapshot, mcp.mcpServers, 'plugin', path.join(root.canonicalPath, '.mcp.json'));
    }
    const settingRank: Record<string, number> = { user: 0, project: 1, local: 2, managed: 3 };
    snapshot.settings.sort((a,b) => settingRank[a.scope] - settingRank[b.scope] || a.source.split(path.sep).length - b.source.split(path.sep).length);
    const denied: string[] = [];
    for (const setting of snapshot.settings) {
      if (typeof setting.values.agent === 'string') snapshot.defaultAgent = { name: setting.values.agent, source: setting.source, status: 'configured' };
      const permissions = setting.values.permissions as { deny?: unknown[] } | undefined;
      for (const rule of Array.isArray(permissions?.deny) ? permissions.deny : []) if (typeof rule === 'string') { const match = rule.match(/^Agent\(([^)]+)\)$/); if (match) denied.push(match[1]); }
      const hooks = setting.values.hooks;
      if (hooks && typeof hooks === 'object') for (const [event, groups] of Object.entries(hooks)) if (Array.isArray(groups)) for (const group of groups) if (group && typeof group === 'object') for (const hook of Array.isArray(group.hooks) ? group.hooks : []) snapshot.hooks.push({ source: setting.source, scope: setting.scope, event, matcher: typeof group.matcher === 'string' ? group.matcher : '', type: String(hook?.type || 'unknown'), summary: redactValue(hook) });
    }
    resolveAgents(snapshot.agents, denied);
    const skillPriority = { managed: 0, user: 1, project: 2, plugin: 3 };
    for (const group of Map.groupBy(snapshot.skills, item => item.name).values()) {
      const valid = group.filter(item => item.status !== 'invalid');
      const best = Math.min(...valid.map(item => skillPriority[item.scope]));
      for (const item of valid) if (skillPriority[item.scope] > best) item.status = 'shadowed'; else if (valid.filter(other => skillPriority[other.scope] === best).length > 1) item.status = 'ambiguous';
    }
    if (snapshot.defaultAgent.name) {
      const matches = snapshot.agents.filter(item => item.name === snapshot.defaultAgent.name);
      snapshot.defaultAgent.status = matches.find(item => item.status === 'effective') ? 'effective' : matches.find(item => !['invalid','shadowed'].includes(item.status))?.status || matches[0]?.status || 'missing';
    }
    if (snapshot.agents.reduce((count, agent) => count + agent.description.length / 4, 0) > 15000) snapshot.warnings.push('Combined descriptions may exceed 15000 tokens (estimate).');
    snapshot.warnings.push('Effective configuration reflects persistent files; CLI-only --agents/settings and session environment can override it.');
    if (this.metadataWarning) snapshot.warnings.push(this.metadataWarning);
    this.cache.set(cacheKey, snapshot); return snapshot;
  }
  private addMcp(snapshot: ConfigurationSnapshot, servers: unknown, scope: string, source: string) {
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return;
    for (const [name, config] of Object.entries(servers)) {
      if (!config || typeof config !== 'object') continue;
      const transport = typeof config.type === 'string' ? config.type : 'stdio';
      const summary = { type: transport, command: typeof config.command === 'string' ? redactValue(config.command,'command') : undefined, argumentCount: Array.isArray(config.args) ? config.args.length : 0, url: typeof config.url === 'string' ? redactValue(config.url,'url') : undefined, env: redactValue(config.env, 'env'), headers: redactValue(config.headers, 'headers') };
      snapshot.mcp.push({ name, scope, source, transport, summary, conflict: false, effective: true });
    }
    const ranks: Record<string,number> = { managed: 0, local: 1, project: 2, user: 3, plugin: 4 };
    for (const server of snapshot.mcp) {
      const matches = snapshot.mcp.filter(item => item.name === server.name);
      server.conflict = matches.length > 1;
      const bestRank = Math.min(...matches.map(item => ranks[item.scope]));
      const winners = matches.filter(item => ranks[item.scope] === bestRank);
      server.effective = winners.length === 1 && winners[0] === server;
    }
  }
}
