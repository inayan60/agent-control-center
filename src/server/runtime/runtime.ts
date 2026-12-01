import { randomBytes } from 'node:crypto';
import { AppStore, type ClaudeInstance } from '../db/store';
import { FilesystemPolicy } from '../filesystem/policy';
import { dataDirectory, instanceDirectory, detectPlatform } from '../platform/environment';
import { ConfigurationService } from '../configuration/service';
import { createClaudeClient, type ClaudeClient } from '../claude/client';
import { ConfigurationChanges } from '../configuration/changes';
import { ClaudeSessionPoller } from '../live/poller';
import { SessionControl } from '../live/control';
import { ObservationService } from '../observation/service';
import { HistoryService } from '../history/service';
import { ManagedService } from '../managed/service';

export class AgentControlRuntime {
  readonly store: AppStore;
  readonly filesystem = new FilesystemPolicy();
  readonly csrfToken = randomBytes(32).toString('hex');
  readonly instance: ClaudeInstance;
  readonly platform = detectPlatform();
  readonly configuration: ConfigurationService;
  readonly changes: ConfigurationChanges;
  readonly control:SessionControl;
  readonly observation:ObservationService;
  private livePoller?:ClaudeSessionPoller;
  private historyService?:HistoryService;
  private managedService?:ManagedService;
  private client?: ClaudeClient;
  private metadataReady=new Map<string,Promise<void>>();
  private metadataFailed=new Map<string,number>();
  private disposed = false;
  private readonly cleanups = new Set<() => void>();
  constructor(directory = dataDirectory(), configDirectory = instanceDirectory()) {
    this.store = new AppStore(directory);
    try { this.instance = this.store.activateInstance(configDirectory); this.configuration = new ConfigurationService(this.store, this.instance, this.filesystem); this.changes=new ConfigurationChanges(this.configuration);this.control=new SessionControl(this);this.observation=new ObservationService(this); }
    catch (error) { this.store.close(); throw error; }
  }
  get isDisposed() { return this.disposed; }
  get claude(){return this.client??=createClaudeClient(this.instance.canonicalPath);}
  get poller(){return this.livePoller??=new ClaudeSessionPoller(()=>this.claude,async()=>{await this.ensureMetadata();return this.configuration.version;});}
  get history(){return this.historyService??=new HistoryService(this);}
  get managed(){return this.managedService??=new ManagedService(this);}
  ensureMetadata(projectId?:string,force=false) {
    const key=projectId||'global';
    const failed=this.metadataFailed.get(key);
    if(failed && (force||Date.now()-failed>=30000)){this.metadataReady.delete(key);this.metadataFailed.delete(key);if(!this.client?.launcher){this.client?.dispose();this.client=undefined;}}
    const existing=this.metadataReady.get(key);if(existing)return existing;
    const promise=(async()=>{
      this.client ??= createClaudeClient(this.instance.canonicalPath);
      const project=projectId?this.store.listProjects(this.instance.id).find(item=>item.id===projectId):undefined;
      if(projectId&&!project)return;
      try { this.configuration.version=await this.client.getVersion(); this.configuration.setPlugins(await this.client.getPlugins(project?.canonicalPath),key); }
      catch { this.metadataFailed.set(key,Date.now());this.configuration.metadataWarning='Claude metadata/plugin schema is unavailable or unverified. Rescan retries failures after cooldown; use a supported native installation.'; }
      this.configuration.invalidate();
    })();this.metadataReady.set(key,promise);return promise;
  }
  onDispose(cleanup: () => void) {
    if (this.disposed) { cleanup(); return () => {}; }
    this.cleanups.add(cleanup);
    return () => { this.cleanups.delete(cleanup); };
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    try { for (const cleanup of this.cleanups) { try { cleanup(); } catch { /* Finish releasing other owners. */ } } }
    finally { this.cleanups.clear(); this.managedService?.dispose();this.historyService?.dispose();this.livePoller?.dispose();this.control.dispose(); this.client?.dispose(); this.changes.dispose(); this.configuration.dispose(); this.store.close(); }
  }
}
const key = Symbol.for('agent-control-center.runtime.v1');
type Registry = { runtime?: AgentControlRuntime; shutdownRegistered?: boolean };
const globals = globalThis as typeof globalThis & { [key]?: Registry };
function registry() { return globals[key] ??= {}; }
export function getRuntime() {
  const owner = registry();
  if (!owner.runtime || owner.runtime.isDisposed) owner.runtime = new AgentControlRuntime();
  return owner.runtime;
}
export function registerShutdown() {
  const owner = registry();
  if (owner.shutdownRegistered) return;
  owner.shutdownRegistered = true;
  for (const signal of ['SIGINT', 'SIGTERM', 'beforeExit'] as const) process.once(signal, () => owner.runtime?.dispose());
}
