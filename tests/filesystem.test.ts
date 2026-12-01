import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FilesystemPolicy, isWithin, validateAbsolutePath } from '../src/server/filesystem/policy';

let temporary: string;
beforeEach(() => { temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-policy-')); });
afterEach(() => { fs.rmSync(temporary, { recursive: true, force: true }); });
describe('FilesystemPolicy with fixture-only roots', () => {
  it('permits documented files while refusing secrets and arbitrary project contents', () => {
    fs.mkdirSync(path.join(temporary, '.claude', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(temporary, '.claude', 'agents', 'fixture.md'), 'synthetic definition');
    fs.writeFileSync(path.join(temporary, 'CLAUDE.md'), 'synthetic instructions');
    const policy = new FilesystemPolicy();
    const root = policy.registerRoot(temporary, 'project');
    expect(policy.readText(root, '.claude/agents/fixture.md')).toBe('synthetic definition');
    for (const name of ['.credentials.json', '.env', 'source.ts', '../sibling/CLAUDE.md', '.claude/agents/../../.credentials.json', 'C:\\other\\CLAUDE.md']) expect(() => policy.authorize(root, name, 'read')).toThrow();
    expect(() => policy.authorize(root, 'CLAUDE.md', 'write')).toThrow();
    expect(policy.authorize(root, '.claude/agents/new.md', 'write')).toContain('new.md');
    expect(() => policy.authorize(root, '.claude/settings.json', 'write')).toThrow();
  });
  it('rejects a junction/symlink escape and a replaced root', () => {
    const project = path.join(temporary, 'project');
    const outside = path.join(temporary, 'outside');
    fs.mkdirSync(path.join(project, '.claude'), { recursive: true }); fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'fixture.md'), 'outside synthetic content');
    fs.symlinkSync(outside, path.join(project, '.claude', 'agents'), process.platform === 'win32' ? 'junction' : 'dir');
    const policy = new FilesystemPolicy(); const root = policy.registerRoot(project, 'project');
    expect(() => policy.readText(root, '.claude/agents/fixture.md')).toThrow();
    fs.renameSync(project, path.join(temporary, 'old'));
    fs.symlinkSync(outside, project, process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => policy.authorize(root, 'CLAUDE.md', 'read')).toThrow();
  });
  it('requires the target to exist for reads and limits document size', () => {
    const policy = new FilesystemPolicy(); const root = policy.registerRoot(temporary, 'project');
    expect(() => policy.readText(root, 'CLAUDE.md')).toThrow();
    fs.writeFileSync(path.join(temporary, 'CLAUDE.md'), Buffer.alloc(1024 * 1024 + 1));
    expect(() => policy.readText(root, 'CLAUDE.md')).toThrow('file_size_denied');
  });
  it('rejects a descriptor opened through a transient junction swap', () => {
    const agents = path.join(temporary, '.claude', 'agents');
    const backup = path.join(temporary, 'backup');
    const outside = path.join(temporary, 'outside');
    fs.mkdirSync(agents, { recursive: true }); fs.mkdirSync(outside);
    fs.writeFileSync(path.join(agents, 'fixture.md'), 'authorized fixture');
    fs.writeFileSync(path.join(outside, 'fixture.md'), 'unauthorized fixture');
    const policy = new FilesystemPolicy(); const root = policy.registerRoot(temporary, 'project');
    const original = fs.openSync;
    const spy = vi.spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
      fs.renameSync(agents, backup);
      fs.symlinkSync(outside, agents, process.platform === 'win32' ? 'junction' : 'dir');
      try { return original(...args); }
      finally { fs.unlinkSync(agents); fs.renameSync(backup, agents); }
    });
    try { expect(() => policy.readText(root, '.claude/agents/fixture.md')).toThrow('file_changed'); }
    finally { spy.mockRestore(); }
  });
  it('rejects hardlinked documents', () => {
    fs.mkdirSync(path.join(temporary, '.claude', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(temporary, 'outside.txt'), 'synthetic sensitive file');
    fs.linkSync(path.join(temporary, 'outside.txt'), path.join(temporary, '.claude', 'agents', 'linked.md'));
    const policy = new FilesystemPolicy(); const root = policy.registerRoot(temporary, 'project');
    expect(() => policy.readText(root, '.claude/agents/linked.md')).toThrow('file_identity_denied');
  });
  it('reads a complete document even when the operating system returns short reads', () => {
    const text = 'Synthetic document split across several short reads.';
    fs.writeFileSync(path.join(temporary, 'CLAUDE.md'), text);
    const policy = new FilesystemPolicy(); const root = policy.registerRoot(temporary, 'project');
    const original = fs.readSync;
    const limitedRead = (...args: unknown[]) => {
      const [descriptor, buffer, offset, length, position] = args as [number, Buffer, number, number, number];
      return original(descriptor, buffer, offset, Math.min(length, 3), position);
    };
    const spy = vi.spyOn(fs, 'readSync').mockImplementation(limitedRead as typeof fs.readSync);
    try { expect(policy.readText(root, 'CLAUDE.md')).toBe(text); }
    finally { spy.mockRestore(); }
  });
  it('normalizes Windows case with component boundaries and rejects alternate syntax', () => {
    expect(isWithin('C:\\Work', 'c:\\work\\.claude\\agents\\x.md', true)).toBe(true);
    expect(isWithin('C:\\Work', 'C:\\Work-escape\\CLAUDE.md', true)).toBe(false);
    for (const input of ['\\\\server\\share\\project', '\\\\?\\C:\\project', 'C:\\project\\file:secret', 'C:\\project\\..\\other', 'C:\\project.\\file', 'C:relative', 'C:\\project\\file ']) expect(() => validateAbsolutePath(input, 'win32')).toThrow();
  });
});
