import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { canonicalDirectory } from '../filesystem/policy';

export const proposedAction = z.object({
  operation: z.enum(['read_file', 'write_file', 'check', 'local_commit', 'install_dependencies', 'opaque_command', 'permission_change']),
  target: z.string().min(1).max(4096),
  arguments: z.array(z.string().max(4096)).max(32).default([]),
  reason: z.string().max(1000).default(''),
}).strict();
export type ProposedAction = z.infer<typeof proposedAction>;
export type PolicyClassification = 'ALLOW' | 'REVIEW' | 'DENY';
export interface PolicyResult { classification: PolicyClassification; reason: string; target: string | null }
export interface PolicyContext { workspaceRoot: string }
const forbiddenPart = /^(?:\.git|\.codex|\.claude|\.aws|\.ssh|\.azure|\.config|\.npmrc|\.netrc|\.pypirc|node_modules|\.next|\.cache|\.env(?:\..*)?|credentials?(?:\..*)?|secrets?(?:\..*)?|id_(?:rsa|ed25519)|.*\.(?:pem|pfx|p12|key))$/i;
const invalidWindowsPart = /(?:[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$))/i;

/** Authorizes named operations, never shell strings or model-provided policy hints. */
export class ApprovalPolicyEngine {
  evaluate(input: unknown, context: PolicyContext): PolicyResult {
    const parsed = proposedAction.safeParse(input);
    const deny = (reason: string): PolicyResult => ({ classification: 'DENY', reason, target: null });
    if (!parsed.success) return deny('invalid_action');
    const action = parsed.data;
    if (action.operation === 'opaque_command') return deny('opaque_execution_not_authorizable');
    if (action.operation === 'permission_change') return deny('permission_boundary_cannot_expand');
    if (!path.isAbsolute(action.target) || /[\0\r\n]/.test(action.target)) return deny('invalid_target');
    try {
      const root = canonicalDirectory(context.workspaceRoot);
      let target = path.resolve(action.target);
      let relative = path.relative(root, target);
      // Windows temp/user roots can be provided through a DOS short-name alias.
      // Resolve only the trusted root alias, then still validate every descendant.
      const lexicalRelative = path.relative(path.resolve(context.workspaceRoot), target);
      if ((relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) && lexicalRelative !== '..' && !lexicalRelative.startsWith('..' + path.sep) && !path.isAbsolute(lexicalRelative)) { relative = lexicalRelative; target = path.resolve(root, relative); }
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return deny('outside_authorized_workspace');
      if (relative.split(/[\\/]/).some(part => forbiddenPart.test(part))) return deny('protected_target');
      if (action.operation === 'write_file' && relative.replaceAll('\\', '/').toLowerCase() === 'docs/spec.md') return deny('historical_spec_immutable');
      // Windows alternate streams/device/UNC forms are never an operation target.
      if (process.platform === 'win32' && (/^(?:\\\\|\/\/)/.test(target) || target.slice(2).includes(':') || relative.split(/[\\/]/).some(part => invalidWindowsPart.test(part)))) return deny('invalid_windows_target');
      let current = root;
      for (const part of relative.split(path.sep).filter(Boolean)) {
        current = path.join(current, part);
        let info: fs.Stats;
        try { info = fs.lstatSync(current); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') break; throw error; }
        if (info.isSymbolicLink() || (!info.isDirectory() && info.nlink !== 1)) return deny('linked_target');
        const actual = fs.realpathSync.native(current);
        if (path.relative(root, actual).split(path.sep)[0] === '..') return deny('outside_authorized_workspace');
        if (path.relative(root, actual).split(/[\\/]/).some(part => forbiddenPart.test(part))) return deny('protected_target');
        if (action.operation === 'write_file' && path.relative(root, actual).replaceAll('\\', '/').toLowerCase() === 'docs/spec.md') return deny('historical_spec_immutable');
      }
      if (action.operation === 'read_file' || action.operation === 'write_file') {
        if (!relative || action.arguments.length) return deny('invalid_file_operation');
        return { classification: 'ALLOW', reason: 'scoped_file_operation', target };
      }
      if (relative) return deny('project_operation_requires_workspace_root');
      if (action.operation === 'check' && action.arguments.length === 1 && ['lint', 'typecheck', 'unit', 'fixture-browser', 'build', 'git-status', 'git-diff'].includes(action.arguments[0])) {
        if (['git-status', 'git-diff'].includes(action.arguments[0])) return { classification: 'ALLOW', reason: 'read_only_repository_metadata', target };
        return { classification: 'REVIEW', reason: 'transitive_project_code_requires_review', target };
      }
      if (action.operation === 'local_commit' && action.arguments.length === 1 && /^[a-z]+(?:\([a-z0-9-]+\))?: [^\r\n\0]{1,180}$/.test(action.arguments[0])) return { classification: 'REVIEW', reason: 'local_commit_hooks_require_review', target };
      if (action.operation === 'install_dependencies' && action.arguments.length === 0) return { classification: 'REVIEW', reason: 'local_install_scripts_and_network_require_review', target };
      return deny('unsupported_operation_arguments');
    } catch { return deny('canonical_target_unavailable'); }
  }
}
