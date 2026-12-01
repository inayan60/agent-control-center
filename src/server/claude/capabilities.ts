import type { ClaudeCapabilities } from '@/types/configuration';
export function atLeast(version: string | null, minimum: string) {
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) return false;
  const parts = version.split('.').map(Number), target = minimum.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (parts[i] !== target[i]) return parts[i] > target[i];
  return true;
}
export function capabilitiesFor(version: string | null): ClaudeCapabilities {
  return {
    version, supportsAgentView: atLeast(version, '2.1.303'), supportsAgentJson: atLeast(version, '2.1.303'),
    supportsRespawn: atLeast(version, '2.1.303'), supportsAutoCompactWindow: atLeast(version, '2.1.296'),
    supportsInitialPrompt: atLeast(version, '2.1.303'), supportsHttpHooks: atLeast(version, '2.1.303'),
    supportsHookOnFailure: atLeast(version, '2.1.295'), supportsAgentSetting: atLeast(version, '2.1.303'),
    evidence: version ? 'Conservative documentation baseline; command help probes may further restrict operations.' : 'UNVERIFIED: Claude version has not been checked.',
  };
}
