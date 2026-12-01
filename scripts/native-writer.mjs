import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
export function nativeWriter() {
  const windows=process.platform==='win32';
  const source=path.resolve(windows?'scripts/native/ConfigurationWriter.cs':'scripts/native/configuration-writer.c');
  const hash=createHash('sha256').update(fs.readFileSync(source)).digest('hex').slice(0,16);
  const cache=path.resolve('.cache');
  const directory=path.join(cache,'native');
  for(const folder of [cache,directory]) {
    if(!fs.existsSync(/* turbopackIgnore: true */ folder))fs.mkdirSync(folder,{mode:0o700});
    const info=fs.lstatSync(folder);
    if(!info.isDirectory()||info.isSymbolicLink()||fs.realpathSync.native(folder)!==folder)throw new Error('native_cache_untrusted');
    if(!windows&&(info.uid!==process.getuid?.()||(info.mode&0o022)!==0))throw new Error('native_cache_untrusted');
  }
  const executable=path.join(directory,`configuration-writer-${hash}${windows?'.exe':''}`);
  if(!fs.existsSync(executable)) {
    const temporary=`${executable}-${process.pid}.building`;
    const compiler=windows?path.join(process.env.SystemRoot||'C:\\Windows','Microsoft.NET/Framework64/v4.0.30319/csc.exe'):['/usr/bin/cc','/usr/bin/clang'].find(candidate=>fs.existsSync(candidate));
    if(!compiler)throw new Error('native_writer_unavailable');
    execFileSync(compiler,windows?['/nologo','/target:exe','/reference:System.Web.Extensions.dll',`/out:${temporary}`,source]:['-std=c99','-O2','-Wall','-Wextra',source,'-o',temporary],{shell:false,windowsHide:true,stdio:'pipe',timeout:30000});
    try{fs.renameSync(temporary,executable);}catch(error){if(fs.existsSync(executable))fs.unlinkSync(temporary);else throw error;}
  }
  const info=fs.lstatSync(executable);
  if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||(!windows&&(info.uid!==process.getuid?.()||(info.mode&0o022)!==0)))throw new Error('native_helper_untrusted');
  return executable;
}
