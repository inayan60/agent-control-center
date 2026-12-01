import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../errors';

type Scope = 'project' | 'instance' | 'managed' | 'plugin' | 'mcp-index' | 'transcript';
type Operation = 'read' | 'write';
export type RootCapability = Readonly<{ canonicalPath: string; scope: Scope }>;

export function validateAbsolutePath(input: string, platform = process.platform): string {
  const windows = platform === 'win32';
  const syntax = windows ? path.win32 : path.posix;
  if (!input || input.includes('\0') || !syntax.isAbsolute(input)) throw new AppError('absolute_path_required');
  if (windows && (!/^[A-Za-z]:\\/.test(input) || input.slice(2).includes(':') || /[. ](?:[\\/]|$)/.test(input) || /[<>"|?*]/.test(input))) throw new AppError('unsafe_windows_path');
  if(windows&&input.slice(3).split(/[\\/]/).some(segment=>/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment)))throw new AppError('unsafe_windows_path');
  if (input.split(/[\\/]/).includes('..')) throw new AppError('path_traversal');
  return syntax.normalize(input);
}
export function isWithin(root: string, target: string, windows = process.platform === 'win32') {
  const syntax = windows ? path.win32 : path.posix;
  const normalize = (value: string) => windows ? value.toLowerCase() : value;
  const relative = syntax.relative(normalize(root), normalize(target));
  return relative === '' || (!relative.split(syntax.sep).includes('..') && !syntax.isAbsolute(relative));
}
export function canonicalDirectory(input: string) {
  const normalized = validateAbsolutePath(input);
  try {
    const canonical = fs.realpathSync.native(normalized);
    if (!fs.statSync(canonical).isDirectory()) throw new AppError('directory_required');
    return canonical;
  } catch (error) { if (error instanceof AppError) throw error; throw new AppError('directory_unavailable'); }
}
function permitted(relative: string, scope: Scope, operation: Operation) {
  const normalized = relative.replaceAll('\\', '/');
  if (scope === 'mcp-index') return operation === 'read' && normalized === '.claude.json';
  if (scope === 'transcript') return operation === 'read' && /^[^./][^/]*\/[^/]+(?:\/subagents\/[^/]+)?\.jsonl$/.test(normalized) && !normalized.includes('..');
  if (scope === 'plugin' && operation === 'write') return false;
  if (scope === 'managed' && operation === 'write') return false;
  if (scope === 'plugin' && operation === 'read' && ['.mcp.json', '.claude-plugin/plugin.json'].includes(normalized)) return true;
  if (normalized.split('/').some(part => part.startsWith('.') && !['.claude', '.mcp.json'].includes(part))) return false;
  const prefix = ['project','managed'].includes(scope) ? '.claude/' : '';
  const document = new RegExp(`^${prefix.replace('.', '\\.')}agents/(?:[^/]+/)*[^/]+\\.md$`, 'i');
  const skill = new RegExp(`^${prefix.replace('.', '\\.')}skills/(?:[^/]+/)+[^/]+\\.md$`, 'i');
  if (operation === 'write') return document.test(normalized) || skill.test(normalized) || (scope === 'project' && normalized === '.claude/settings.local.json');
  const exact = scope === 'managed' ? ['CLAUDE.md','managed-settings.json'] : scope === 'project'
    ? ['CLAUDE.md', 'CLAUDE.local.md', '.claude/CLAUDE.md', '.claude/settings.json', '.claude/settings.local.json', '.mcp.json']
    : ['CLAUDE.md', 'settings.json'];
  return exact.includes(normalized) || document.test(normalized) || skill.test(normalized) || new RegExp(`^${prefix.replace('.', '\\.')}rules/(?:[^/]+/)*[^/]+\\.md$`, 'i').test(normalized);
}
export class FilesystemPolicy {
  registerRoot(directory: string, scope: Scope): RootCapability {
    return Object.freeze({ canonicalPath: canonicalDirectory(directory), scope });
  }
  authorize(root: RootCapability, relative: string, operation: Operation): string {
    if (!relative || path.isAbsolute(relative) || /^[A-Za-z]:|^\\|^\//.test(relative) || relative.includes('\0') || relative.split(/[\\/]/).some(part => part === '..' || part === '' || part.includes(':'))) throw new AppError('path_denied', 403);
    const target = path.resolve(root.canonicalPath, relative);
    validateAbsolutePath(target);
    if (!isWithin(root.canonicalPath, target) || !permitted(relative, root.scope, operation)) throw new AppError('path_denied', 403);
    // Reject links at every existing segment; a registered root may not be retargeted.
    if (fs.realpathSync.native(root.canonicalPath) !== root.canonicalPath) throw new AppError('root_changed', 409);
    const parts = path.relative(root.canonicalPath, target).split(path.sep);
    let current = root.canonicalPath;
    for (let index = 0; index < parts.length; index++) {
      current = path.join(current, parts[index]);
      try {
        const info = fs.lstatSync(current);
        if (info.isSymbolicLink() || !isWithin(root.canonicalPath, fs.realpathSync.native(current))) throw new AppError('link_denied', 403);
        if (index < parts.length - 1 && !info.isDirectory()) throw new AppError('path_denied', 403);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' && operation === 'write') break;
        if (error instanceof AppError) throw error;
        throw new AppError('file_unavailable', 404);
      }
    }
    return target;
  }
  readText(root: RootCapability, relative: string) {
    const target = this.authorize(root, relative, 'read');
    const expected = fs.lstatSync(target, { bigint: true });
    if (!expected.isFile() || expected.nlink !== 1n) throw new AppError('file_identity_denied', 403);
    const descriptor = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    try {
      const info = fs.fstatSync(descriptor, { bigint: true });
      if (info.dev !== expected.dev || info.ino !== expected.ino || info.nlink !== 1n) throw new AppError('file_changed', 409);
      if (!info.isFile() || info.size > 1024 * 1024) throw new AppError('file_size_denied', 413);
      this.authorize(root, relative, 'read');
      const buffer = Buffer.alloc(1024 * 1024 + 1);
      let received = 0;
      while (received < buffer.length) {
        const count = fs.readSync(descriptor, buffer, received, buffer.length - received, received);
        if (count === 0) break;
        received += count;
      }
      if (received > 1024 * 1024) throw new AppError('file_size_denied', 413);
      if (BigInt(received) !== info.size) throw new AppError('file_changed', 409);
      const content = buffer.subarray(0, received).toString('utf8');
      this.authorize(root, relative, 'read');
      const actual = fs.lstatSync(target, { bigint: true });
      const final = fs.fstatSync(descriptor, { bigint: true });
      if (actual.dev !== expected.dev || actual.ino !== expected.ino || actual.nlink !== 1n || final.size !== info.size || final.mtimeNs !== info.mtimeNs || final.ctimeNs !== info.ctimeNs) throw new AppError('file_changed', 409);
      return content;
    } finally { fs.closeSync(descriptor); }
  }
  readRange(root:RootCapability,relative:string,offset=0,limit=256*1024) {
    if(root.scope!=='transcript'||!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>1024*1024)throw new AppError('range_denied');
    const target=this.authorize(root,relative,'read'),expected=fs.lstatSync(target,{bigint:true});
    if(!expected.isFile()||expected.nlink!==1n)throw new AppError('file_identity_denied',403);
    const descriptor=fs.openSync(target,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
    try {
      const info=fs.fstatSync(descriptor,{bigint:true});
      if(info.dev!==expected.dev||info.ino!==expected.ino||info.nlink!==1n||!info.isFile())throw new AppError('file_changed',409);
      if(info.size>BigInt(Number.MAX_SAFE_INTEGER)||offset>Number(info.size))throw new AppError('range_denied');
      this.authorize(root,relative,'read');
      const buffer=Buffer.alloc(Math.min(limit,Number(info.size)-offset));let received=0;
      while(received<buffer.length){const count=fs.readSync(descriptor,buffer,received,buffer.length-received,offset+received);if(count===0)break;received+=count;}
      this.authorize(root,relative,'read');
      const actual=fs.lstatSync(target,{bigint:true}),final=fs.fstatSync(descriptor,{bigint:true});
      if(received!==buffer.length||actual.dev!==info.dev||actual.ino!==info.ino||actual.nlink!==1n||final.size!==info.size||final.mtimeNs!==info.mtimeNs||final.ctimeNs!==info.ctimeNs)throw new AppError('file_changed',409);
      return {buffer,offset,nextOffset:offset+received,total:Number(info.size),mtime:Number(info.mtimeMs),fingerprint:`${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`};
    }finally{fs.closeSync(descriptor);}
  }
}
