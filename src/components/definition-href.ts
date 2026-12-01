import type { DefinitionKind } from '@/types/configuration';

/** Keep untrusted definition and project identifiers in their URL components. */
export function definitionHref(kind: DefinitionKind, id: string, projectId?: string) {
  return {
    pathname: `/${kind === 'agent' ? 'agents' : 'skills'}/${encodeURIComponent(id)}`,
    query: projectId ? { project: projectId } : undefined,
  };
}
