import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const sourceDigest = 'f642e64347cc8840cfb6586716265370f0fd30d827dfe8db524986d343aad492';
let built;
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const digestSource = file => createHash('sha256').update(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')).digest('hex');
export function nativeProcessHost() {
  if (process.platform !== 'win32') throw new Error('windows_process_host_required');
  const source = path.resolve('scripts/native/OwnedProcessHost.cs');
  if (fs.lstatSync(source).isSymbolicLink() || digestSource(source) !== sourceDigest) throw new Error('native_source_untrusted');
  const cache = path.resolve('.cache'), directory = path.join(cache, 'native');
  for (const folder of [cache, directory]) {
    if (!fs.existsSync(/* turbopackIgnore: true */ folder)) fs.mkdirSync(folder, { mode: 0o700 });
    const stat = fs.lstatSync(folder);
    if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync.native(folder) !== folder) throw new Error('native_cache_untrusted');
  }
  if (built) {
    const stat = fs.lstatSync(built.executable);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || digest(built.executable) !== built.digest) throw new Error('native_helper_untrusted');
    return built.executable;
  }
  // Never trust a disk cache from a previous process. The expected binary digest
  // comes from this process's compilation and remains in module-private memory.
  const executable = path.join(directory, `owned-process-host-${sourceDigest.slice(0, 16)}-${randomUUID()}.exe`);
  {
    const temporary = `${executable}-${randomUUID()}.building`;
    // An unknown Windows installation fails closed; environment text cannot
    // redirect compilation to an executable in a writable workspace.
    const windowsRoot = process.env.SystemRoot;
    if (windowsRoot?.toLowerCase() !== 'c:\\windows') throw new Error('native_compiler_untrusted');
    const compiler = path.join(windowsRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
    const compilerStat = fs.lstatSync(compiler);
    if (!compilerStat.isFile() || compilerStat.isSymbolicLink() || fs.realpathSync.native(compiler).toLowerCase() !== compiler.toLowerCase() || fs.readFileSync(/* turbopackIgnore: true */ compiler).subarray(0, 2).toString() !== 'MZ') throw new Error('native_compiler_untrusted');
    try {
      execFileSync(compiler, ['/nologo', '/target:exe', `/out:${temporary}`, source], { shell: false, windowsHide: true, stdio: 'pipe', timeout: 30000 });
      const expected = digest(temporary);
      if (digestSource(source) !== sourceDigest || fs.existsSync(executable)) throw new Error('native_source_untrusted');
      fs.renameSync(temporary, executable); built = { executable, digest: expected };
    } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  }
  const stat = fs.lstatSync(executable);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || digest(executable) !== built.digest) throw new Error('native_helper_untrusted');
  return executable;
}
