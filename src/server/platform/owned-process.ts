import { spawn, type SpawnOptionsWithoutStdio } from 'node:child_process';
// Repository-owned compiled host; protocol text remains stdio data.
// @ts-expect-error standalone build module has no declaration file
import { nativeProcessHost } from '../../../scripts/native-process-host.mjs';

/** Windows jobs contain ordinary descendants, not arbitrary external creation APIs. */
export function spawnOwnedProcess(executable: string, args: string[], options: SpawnOptionsWithoutStdio) {
  return process.platform === 'win32'
    ? spawn(nativeProcessHost(), [String(process.pid), executable, ...args], { ...options, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    : spawn(executable, args, { ...options, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
}
