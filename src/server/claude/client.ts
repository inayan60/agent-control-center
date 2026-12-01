import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { z } from 'zod';
import { AppError } from '../errors';
import { parseSessions, safeSessionId } from './sessions';
import { canonicalDirectory } from '../filesystem/policy';
import { redactText } from '../security/redaction';

export interface Launcher { executable: string; prefix: string[]; native: boolean }
export interface PluginInventoryItem {name:string;directory:string;projectPath?:string;inPlace?:boolean}
export function resolveLauncher(): Launcher | null {
  if (process.env.ACC_ENABLE_RUNTIME !== '1' && process.env.ACC_TESTING !== '1') return null;
  const names = process.env.ACC_CLAUDE_EXECUTABLE ? [process.env.ACC_CLAUDE_EXECUTABLE] : [];
  for (const candidate of names) {
    try {
      if (!path.isAbsolute(candidate) || /\.(cmd|bat|ps1)$/i.test(candidate)) continue;
      const executable=fs.realpathSync.native(candidate);
      if(!fs.statSync(executable).isFile()) continue;
      fs.accessSync(executable,fs.constants.X_OK);
      if(process.platform==='win32') {
        if(path.extname(executable).toLowerCase()!=='.exe') continue;
        const fd=fs.openSync(executable,'r'); const header=Buffer.alloc(2);
        try { fs.readSync(fd,header,0,2,0); } finally { fs.closeSync(fd); }
        if(header.toString('ascii')!=='MZ') continue;
      }
      let native=true;
      if(process.platform!=='win32') {
        const descriptor=fs.openSync(executable,'r'),header=Buffer.alloc(4);
        try{fs.readSync(descriptor,header,0,4,0);}finally{fs.closeSync(descriptor);}
        native=header.equals(Buffer.from([0x7f,0x45,0x4c,0x46]))||[0xfeedface,0xfeedfacf,0xcefaedfe,0xcffaedfe,0xcafebabe,0xbebafeca].includes(header.readUInt32BE());
      }
      return {executable,prefix:[],native};
    } catch { /* Do not disclose launcher errors or paths. */ }
  }
  return null;
}
export class ClaudeClient {
  readonly cancellation=new AbortController();
  constructor(readonly launcher: Launcher | null, readonly configDirectory: string) {}
  dispose() { this.cancellation.abort(); }
  private async execute(args: readonly string[], options: { cwd?:string; signal?:AbortSignal }={}) {
    if(!this.launcher) throw new AppError('claude_native_launcher_unavailable',503);
    const launcher=this.launcher;
    return new Promise<string>((resolve,reject)=>{
      let bytes=0, output='', stderr='', settled=false, timedOut=false;
      const signal=AbortSignal.any([this.cancellation.signal,...(options.signal?[options.signal]:[])]);
      const child=spawn(launcher.executable,[...launcher.prefix,...args],{shell:false,windowsHide:true,cwd:options.cwd,signal,stdio:['ignore','pipe','pipe'],env:{...process.env,CLAUDE_CONFIG_DIR:this.configDirectory}});
      const timer=setTimeout(()=>{timedOut=true;child.kill();},15000);
      const finish=(error?:AppError)=>{if(settled)return;settled=true;clearTimeout(timer);if(error)reject(error);else resolve(output);};
      child.stdout.setEncoding('utf8'); child.stdout.on('data',(chunk:string)=>{bytes+=Buffer.byteLength(chunk);if(bytes>4*1024*1024){child.kill();finish(new AppError('claude_output_limit',502));}else output+=chunk;});
      child.stderr.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>4*1024*1024){child.kill();finish(new AppError('claude_output_limit',502));}else stderr+=chunk.toString('utf8');});
      child.on('error',()=>finish(new AppError(signal.aborted?'claude_cancelled':'claude_process_unavailable',503)));
      child.on('close',code=>finish(timedOut?new AppError('claude_timeout',504):code!==0?new AppError(/workspace\s+(?:is\s+)?not\s+trusted/i.test(stderr)?'workspace_not_trusted':'claude_command_failed',502):undefined));
    });
  }
  async getVersion() { const output=await this.execute(['--version']);const match=output.trim().match(/^(\d+\.\d+\.\d+)(?:\s|$)/);if(!match)throw new AppError('claude_version_unrecognized',502);return match[1]; }
  async listSessions(signal?:AbortSignal){return parseSessions(await this.execute(['agents','--json','--all'],{signal}));}
  async getDaemonStatus(signal?:AbortSignal):Promise<'available'|'unavailable'>{try{await this.execute(['daemon','status'],{signal});return 'available';}catch{return 'unavailable';}}
  async action(action:'stop'|'respawn'|'rm',id:string){if(!safeSessionId(id))throw new AppError('session_identifier_unsupported');await this.execute([action,id]);}
  async logs(id:string){if(!safeSessionId(id))throw new AppError('session_identifier_unsupported');return redactText((await this.execute(['logs',id])).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'')).slice(-128*1024);}
  async dispatch(input:{cwd:string;prompt:string;agent?:string}) {
    if(!this.launcher?.native)throw new AppError('dispatch_native_launcher_required',503);
    if(!input.prompt.trim()||input.prompt.length>12000||input.prompt.includes('\0'))throw new AppError('invalid_prompt');
    if(input.prompt.trimStart().startsWith('-'))throw new AppError('leading_hyphen_transport_unverified');
    const cwd=canonicalDirectory(input.cwd);
    if(input.agent&&(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(input.agent)))throw new AppError('agent_identifier_unsupported');
    await this.execute(['--bg','--permission-mode','default',...(input.agent?['--agent',input.agent]:[]),input.prompt],{cwd});
    return {accepted:true};
  }
  async getPlugins(cwd?:string) {
    let value:unknown;try{value=JSON.parse(await this.execute(['plugin','list','--json'],{cwd}));}catch{throw new AppError('plugin_inventory_unavailable',502);}
    if(!Array.isArray(value))throw new AppError('plugin_schema_unverified',502);
    const schema=z.object({id:z.string().max(256),enabled:z.boolean(),installPath:z.string().max(4096).optional(),readFromFolder:z.string().max(4096).optional(),scope:z.enum(['user','project','local','managed','session']),projectPath:z.string().optional()});
    const plugins:PluginInventoryItem[]=[];
    for(const entry of value.slice(0,256)){const parsed=schema.safeParse(entry);if(!parsed.success)throw new AppError('plugin_schema_unverified',502);if(!parsed.data.enabled||parsed.data.scope==='session')continue;const name=parsed.data.id.split('@')[0];if(!/^[A-Za-z0-9._-]+$/.test(name))continue;const scoped=['project','local'].includes(parsed.data.scope);const projectPath=scoped?(parsed.data.projectPath||cwd):undefined;if(scoped&&(!projectPath||!path.isAbsolute(projectPath)))continue;const directory=parsed.data.readFromFolder||parsed.data.installPath;if(!directory||!path.isAbsolute(directory))throw new AppError('plugin_schema_unverified',502);plugins.push({name,directory,projectPath,inPlace:Boolean(parsed.data.readFromFolder)});}
    return plugins;
  }
}
export function createClaudeClient(configDirectory:string) {
  if(process.env.ACC_TESTING==='1' && process.env.ACC_FAKE_CLAUDE) {
    const script=path.resolve(process.env.ACC_FAKE_CLAUDE);
    if(path.basename(script)!=='fake-claude.mjs' || !fs.existsSync(script))throw new AppError('invalid_fake_configuration',500);
    return new ClaudeClient({executable:process.execPath,prefix:[script],native:true},configDirectory);
  }
  return new ClaudeClient(resolveLauncher(),configDirectory);
}
