import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { AppStore } from '../src/server/db/store';
let fixture: string;
let store: AppStore | undefined;
beforeEach(() => { fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-store-')); });
afterEach(() => { store?.close(); store = undefined; fs.rmSync(fixture, { recursive: true, force: true }); });
it('migrates once, persists app-owned metadata and keeps content indexing off', () => {
  const data = path.join(fixture, 'data');
  store = new AppStore(data);
  const instance = store.activateInstance(fixture);
  const project = store.addProject(instance.id, 'Fixture project', fixture);
  expect(store.database.pragma('user_version', { simple: true })).toBeGreaterThanOrEqual(2);
  expect(store.database.prepare("SELECT value FROM app_settings WHERE key='transcriptContentIndexing'").get()).toEqual({ value: 'false' });
  store.close(); store = new AppStore(data);
  expect(store.activateInstance(fixture).id).toBe(instance.id);
  expect(store.listProjects(instance.id)[0].id).toBe(project.id);
});
it('isolates instances, prevents duplicate canonical projects and removes only registry rows', () => {
  store = new AppStore(path.join(fixture, 'data'));
  const first = store.activateInstance(fixture);
  const second = store.activateInstance(path.join(fixture, 'not-created-instance'));
  const project = store.addProject(first.id, 'Fixture', fixture);
  expect(() => store!.addProject(first.id, 'Duplicate', fixture)).toThrow('project_already_registered');
  expect(store.listProjects(second.id)).toEqual([]);
  expect(() => store!.renameProject(second.id, project.id, 'Wrong instance')).toThrow('project_missing');
  store.renameProject(first.id, project.id, 'Renamed');
  expect(store.listProjects(first.id)[0].name).toBe('Renamed');
  store.removeProject(first.id, project.id);
  expect(fs.existsSync(fixture)).toBe(true);
  expect(store.listProjects(first.id)).toEqual([]);
});
it('rejects a second store owner and releases ownership when closed', () => {
  const data = path.join(fixture, 'data'); store = new AppStore(data);
  expect(() => new AppStore(data)).toThrow('private_storage_unavailable_or_in_use');
  store.close(); store = new AppStore(data);
  expect(store.database.open).toBe(true);
});
it.runIf(process.platform === 'win32')('replaces explicit broad Windows grants on the app directory and existing database', () => {
  const data = path.join(fixture, 'data'); store = new AppStore(data); store.close();
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const options = { encoding: 'utf8' as const, windowsHide: true, env: { ...process.env, ACC_TEST_STORAGE: data } };
  execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; $db=[System.IO.Path]::Combine($env:ACC_TEST_STORAGE,'control.db'); foreach($target in @($env:ACC_TEST_STORAGE,$db)) { $isDirectory=[System.IO.Directory]::Exists($target); if($isDirectory) { $acl=[System.IO.Directory]::GetAccessControl($target,'Access') } else { $acl=[System.IO.File]::GetAccessControl($target,'Access') }; $rule=New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier('S-1-1-0')),'FullControl','Allow'); $acl.AddAccessRule($rule); if($isDirectory) { [System.IO.Directory]::SetAccessControl($target,$acl) } else { [System.IO.File]::SetAccessControl($target,$acl) } }"], options);
  store = new AppStore(data);
  const result = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; $sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $count=0; $db=[System.IO.Path]::Combine($env:ACC_TEST_STORAGE,'control.db'); foreach($target in @($env:ACC_TEST_STORAGE,$db)) { if([System.IO.Directory]::Exists($target)) { $acl=[System.IO.Directory]::GetAccessControl($target,'Access') } else { $acl=[System.IO.File]::GetAccessControl($target,'Access') }; foreach($rule in $acl.Access) { if($rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -ne $sid) { $count++ } } }; Write-Output $count"], options);
  expect(result.trim()).toBe('0');
});
it('refuses a populated unrelated directory rather than changing its permissions', () => {
  fs.writeFileSync(path.join(fixture, 'unrelated.txt'), 'keep me');
  expect(() => new AppStore(fixture)).toThrow('unsafe_data_directory_contents');
});
