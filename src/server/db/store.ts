import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { AppError } from '../errors';
import { canonicalDirectory } from '../filesystem/policy';

export interface Project { id: string; instanceId: string; name: string; canonicalPath: string; createdAt: string }
export interface ClaudeInstance { id: string; canonicalPath: string; isActive: boolean }

function secureDirectory(directory: string) {
  if (!path.isAbsolute(directory) || path.parse(directory).root === path.resolve(directory)) throw new AppError('unsafe_data_directory', 500);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(directory).isSymbolicLink()) throw new AppError('unsafe_data_directory', 500);
  const ownedNames = new Set(['control.db', 'control.db-wal', 'control.db-shm']);
  for (const entry of fs.readdirSync(directory)) {
    const info = fs.lstatSync(path.join(directory, entry));
    if (!ownedNames.has(entry) || !info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new AppError('unsafe_data_directory_contents', 500);
  }
  if (process.platform !== 'win32') {
    fs.chmodSync(directory, 0o700);
    for (const entry of fs.readdirSync(directory)) fs.chmodSync(path.join(directory, entry), 0o600);
    return;
  }
  const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  try {
    // Fixed script; path is passed as environment data, never shell source.
    const script = `$ErrorActionPreference='Stop'; $sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User;
      $directoryAcl=[System.IO.Directory]::GetAccessControl($env:ACC_PRIVATE_STORAGE,'Access,Owner');
      $owner=$directoryAcl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value;
      if($owner -notin @($sid.Value,'S-1-5-18','S-1-5-32-544')) { throw 'Untrusted storage owner' };
      $directoryAcl.SetAccessRuleProtection($true,$false);
      foreach($rule in @($directoryAcl.Access)) { $directoryAcl.RemoveAccessRuleSpecific($rule) };
      $directoryAcl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')));
      [System.IO.Directory]::SetAccessControl($env:ACC_PRIVATE_STORAGE,$directoryAcl);
      foreach($name in @('control.db','control.db-wal','control.db-shm')) {
        $target=[System.IO.Path]::Combine($env:ACC_PRIVATE_STORAGE,$name);
        if([System.IO.File]::Exists($target)) {
          $fileAcl=[System.IO.File]::GetAccessControl($target,'Access,Owner');
          $owner=$fileAcl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value;
          if($owner -notin @($sid.Value,'S-1-5-18','S-1-5-32-544')) { throw 'Untrusted storage owner' };
          $fileAcl.SetAccessRuleProtection($true,$false);
          foreach($rule in @($fileAcl.Access)) { $fileAcl.RemoveAccessRuleSpecific($rule) };
          $fileAcl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','Allow')));
          [System.IO.File]::SetAccessControl($target,$fileAcl);
        }
      }`;
    execFileSync(path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: 'pipe', timeout: 10000, env: { ...process.env, ACC_PRIVATE_STORAGE: directory } });
  } catch { throw new AppError('private_storage_permissions_failed', 500); }
}
export class AppStore {
  readonly database: Database.Database;
  constructor(directory: string) {
    secureDirectory(directory);
    const file = path.join(directory, 'control.db');
    if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new AppError('unsafe_database', 500);
    this.database = new Database(file, { timeout: 1000 });
    try {
      this.database.pragma('foreign_keys = ON');
      this.database.pragma('secure_delete = ON');
      this.database.pragma('locking_mode = EXCLUSIVE');
      this.database.pragma('journal_mode = WAL');
      this.database.transaction(() => {
        const version = this.database.pragma('user_version', { simple: true }) as number;
        if (version > 6) throw new AppError('database_version_unsupported', 500);
        if (version < 1) {
          this.database.exec(`
            CREATE TABLE claude_instances (id TEXT PRIMARY KEY, canonical_path TEXT NOT NULL UNIQUE, is_active INTEGER NOT NULL DEFAULT 0);
            CREATE UNIQUE INDEX one_active_instance ON claude_instances(is_active) WHERE is_active = 1;
            CREATE TABLE projects (id TEXT PRIMARY KEY, instance_id TEXT NOT NULL REFERENCES claude_instances(id), name TEXT NOT NULL, canonical_path TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(instance_id, canonical_path));
            CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            PRAGMA user_version = 1;
          `);
          this.database.prepare('INSERT INTO app_settings(key,value) VALUES (?,?)').run('transcriptContentIndexing', 'false');
        }
        if (version < 2) this.database.exec(`
          CREATE TABLE config_backups (id TEXT PRIMARY KEY, instance_id TEXT NOT NULL, target TEXT NOT NULL, before_text TEXT, before_fingerprint TEXT, created_at TEXT NOT NULL, status TEXT NOT NULL);
          CREATE TABLE agent_assignments (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, source_path TEXT NOT NULL, target_path TEXT NOT NULL, source_fingerprint TEXT NOT NULL, project_fingerprint TEXT NOT NULL, copied_at TEXT NOT NULL, last_known_source_fingerprint TEXT NOT NULL, UNIQUE(project_id,target_path));
          PRAGMA user_version = 2;
        `);
        if(version<3)this.database.exec(`
          CREATE TABLE observed_agents (instance_id TEXT NOT NULL,session_id TEXT NOT NULL,agent_id TEXT NOT NULL,agent_type TEXT NOT NULL,project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,source TEXT NOT NULL,started_at TEXT,stopped_at TEXT,received_at TEXT NOT NULL,status TEXT NOT NULL,parent_transcript TEXT,agent_transcript TEXT,PRIMARY KEY(instance_id,session_id,agent_id));
          PRAGMA user_version = 3;
        `);
        if(version<4)this.database.exec(`
          CREATE TABLE history_index (id TEXT PRIMARY KEY,instance_id TEXT NOT NULL,session_id TEXT NOT NULL,agent_id TEXT,kind TEXT NOT NULL,project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,relative_path TEXT NOT NULL,mtime REAL NOT NULL,size INTEGER NOT NULL,fingerprint TEXT NOT NULL,indexed_at TEXT NOT NULL,content_partial INTEGER NOT NULL DEFAULT 0,UNIQUE(instance_id,relative_path));
          CREATE INDEX history_instance_time ON history_index(instance_id,mtime DESC);
          CREATE VIRTUAL TABLE history_fts USING fts5(id UNINDEXED,instance_id UNINDEXED,content);
          INSERT INTO history_fts(history_fts,rank) VALUES('secure-delete',1);
          PRAGMA user_version = 4;
        `);
        if(version<5)this.database.exec(`
          CREATE TABLE managed_sessions (id TEXT PRIMARY KEY, instance_id TEXT NOT NULL REFERENCES claude_instances(id), provider TEXT NOT NULL CHECK(provider='codex'), project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT, thread_id TEXT UNIQUE, turn_id TEXT, mode TEXT NOT NULL CHECK(mode IN ('MANUAL','AUTO_REVIEW','NIGHT')), state TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
          CREATE INDEX managed_instance ON managed_sessions(instance_id,updated_at DESC);
          PRAGMA user_version = 5;
        `);
        if(version<6)this.database.exec(`
          CREATE TABLE approval_decisions (id INTEGER PRIMARY KEY,instance_id TEXT NOT NULL,session_id TEXT NOT NULL,turn_id TEXT NOT NULL,connection_id TEXT NOT NULL,request_id TEXT NOT NULL,mode TEXT NOT NULL,operation TEXT NOT NULL,policy TEXT NOT NULL,decision TEXT NOT NULL,reason TEXT NOT NULL,risk TEXT NOT NULL,digest TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(instance_id,connection_id,session_id,turn_id,request_id));
          CREATE INDEX approval_instance_time ON approval_decisions(instance_id,created_at DESC);
          PRAGMA user_version=6;
        `);
      })();
      // Establish and retain the exclusive WAL connection lock, including on reopen.
      this.database.prepare('INSERT OR IGNORE INTO app_settings(key,value) VALUES (?,?)').run('schema', '1');
      if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
    } catch { this.database.close(); throw new AppError('private_storage_unavailable_or_in_use', 503); }
  }
  activateInstance(directory: string): ClaudeInstance {
    let canonicalPath = path.resolve(directory);
    if (fs.existsSync(directory)) canonicalPath = canonicalDirectory(directory);
    const identity = process.platform === 'win32' ? canonicalPath.toLowerCase() : canonicalPath;
    return this.database.transaction(() => {
      this.database.prepare('UPDATE claude_instances SET is_active = 0').run();
      this.database.prepare('INSERT INTO claude_instances(id,canonical_path,is_active) VALUES (?,?,1) ON CONFLICT(canonical_path) DO UPDATE SET is_active=1').run(randomUUID(), identity);
      const row = this.database.prepare('SELECT id,canonical_path AS canonicalPath FROM claude_instances WHERE is_active=1').get() as ClaudeInstance;
      return { ...row, isActive: true };
    })();
  }
  listProjects(instanceId: string): Project[] {
    return this.database.prepare('SELECT id,instance_id AS instanceId,name,canonical_path AS canonicalPath,created_at AS createdAt FROM projects WHERE instance_id=? ORDER BY name COLLATE NOCASE').all(instanceId) as Project[];
  }
  addProject(instanceId: string, name: string, directory: string) {
    const canonicalPath = canonicalDirectory(directory);
    const identity = process.platform === 'win32' ? canonicalPath.toLowerCase() : canonicalPath;
    if (this.listProjects(instanceId).some(project => project.canonicalPath === identity)) throw new AppError('project_already_registered', 409);
    const project: Project = { id: randomUUID(), instanceId, name, canonicalPath: identity, createdAt: new Date().toISOString() };
    this.database.prepare('INSERT INTO projects(id,instance_id,name,canonical_path,created_at) VALUES (?,?,?,?,?)').run(project.id, instanceId, name, identity, project.createdAt);
    return project;
  }
  renameProject(instanceId: string, id: string, name: string) {
    if (!this.database.prepare('UPDATE projects SET name=? WHERE instance_id=? AND id=?').run(name, instanceId, id).changes) throw new AppError('project_missing', 404);
  }
  removeProject(instanceId: string, id: string) {
    if (!this.database.prepare('DELETE FROM projects WHERE instance_id=? AND id=?').run(instanceId, id).changes) throw new AppError('project_missing', 404);
  }
  close() { if (this.database.open) this.database.close(); }
}
