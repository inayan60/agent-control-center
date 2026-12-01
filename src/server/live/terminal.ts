import path from 'node:path';
import type { Launcher } from '../claude/client';
import { AppError } from '../errors';
import { safeSessionId } from '../claude/sessions';
import { canonicalDirectory } from '../filesystem/policy';

export class TerminalLauncher {
  constructor(readonly launcher:Launcher|null){}
  command(cwd:string,id?:string) {
    if(!this.launcher?.native||this.launcher.prefix.length)throw new AppError('terminal_native_launcher_required',503);
    if(id&&!safeSessionId(id))throw new AppError('session_identifier_unsupported');
    const directory=canonicalDirectory(cwd),executable=this.launcher.executable;
    if(!path.isAbsolute(executable))throw new AppError('terminal_native_launcher_required',503);
    const quote=(value:string)=>`'${value.replaceAll("'",process.platform==='win32'?"''":"'\\''")}'`;
    const command=process.platform==='win32'?`Set-Location -LiteralPath ${quote(directory)}; & ${quote(executable)}${id?` attach ${quote(id)}`:''}`:`cd -- ${quote(directory)} && ${quote(executable)}${id?` attach ${quote(id)}`:''}`;
    return {command,automatic:false,explanation:process.platform==='win32'?'Copy into Windows Terminal / PowerShell. Automatic terminal opening is not verified.':'Copy into your terminal. Automatic terminal opening is not verified.'};
  }
}
