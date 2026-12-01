import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { AppError } from '../errors';
import { fingerprint } from '../configuration/documents';
import type { AppStore } from '../db/store';
import { FilesystemPolicy, type RootCapability } from './policy';
// Fixed helper build. Configuration text travels through JSON stdin to a native .exe.
// @ts-expect-error Repository-owned build utility has no external declaration.
import { nativeWriter } from '../../../scripts/native-writer.mjs';

export class ConfigurationWriter {
  constructor(readonly policy: FilesystemPolicy, readonly store: AppStore, readonly instanceId: string) {}
  current(root: RootCapability, relative: string): string | null {
    const target=this.policy.authorize(root,relative,'write');
    return fs.existsSync(target)?this.policy.readText(root,relative):null;
  }
  write(root: RootCapability, relative: string, expected: string|null, after:string|null) {
    const target=this.policy.authorize(root,relative,'write'),before=this.current(root,relative);
    if((before===null?null:fingerprint(before))!==expected)throw new AppError('proposal_stale',409);
    const backupId=randomUUID();
    this.store.database.prepare('INSERT INTO config_backups VALUES (?,?,?,?,?,?,?)').run(backupId,this.instanceId,target,before,expected,new Date().toISOString(),'prepared');
    try {
      let result:string;
      try {
        let input:Buffer|string=JSON.stringify({root:root.canonicalPath,relative:relative.replaceAll('\\','/'),expected,after});
        if(process.platform!=='win32') {
          const parts=[Buffer.from(root.canonicalPath),Buffer.from(relative.replaceAll('\\','/')),before===null?null:Buffer.from(before),after===null?null:Buffer.from(after)];
          const header=Buffer.alloc(16);parts.forEach((part,index)=>header.writeInt32LE(part?.length??-1,index*4));input=Buffer.concat([header,...parts.filter(part=>part!==null)]);
        }
        result=execFileSync(nativeWriter(),[],{windowsHide:true,shell:false,encoding:'utf8',input,timeout:15000,maxBuffer:8192});
      }
      catch(error){let code='native_write_refused';try{const parsed=JSON.parse(String((error as {stdout?:unknown}).stdout||''));if(/^[a-z_0-9]+$/.test(parsed.error))code=parsed.error;}catch{}throw new AppError(code,409);}
      if(JSON.parse(result).ok!==true)throw new AppError('write_verification_failed',409);
      this.store.database.prepare('UPDATE config_backups SET status=? WHERE id=?').run('verified',backupId);return {backupId};
    } catch(error){this.store.database.prepare('UPDATE config_backups SET status=? WHERE id=?').run('failed',backupId);throw error;}
  }
}
