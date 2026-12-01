import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { AppStore } from '../src/server/db/store';
import { FilesystemPolicy } from '../src/server/filesystem/policy';
import { ConfigurationService } from '../src/server/configuration/service';
import { ConfigurationChanges, changeSchema } from '../src/server/configuration/changes';
import { fingerprint } from '../src/server/configuration/documents';
let directory:string,store:AppStore,service:ConfigurationService,changes:ConfigurationChanges,projectId:string;
const source='---\n# keep comment\nname: reviewer\ndescription: Synthetic review\ncustom: keep\n---\nSafe instructions\n';
function write(relative:string,content:string){const file=path.join(directory,relative);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,content);}
function propose(input:Record<string,unknown>){return changes.propose(changeSchema.parse(input));}
beforeEach(()=>{
  directory=fs.mkdtempSync(path.join(os.tmpdir(),'acc-changes-'));for(const name of ['config','project','managed'])fs.mkdirSync(path.join(directory,name));
  store=new AppStore(path.join(directory,'data'));const instance=store.activateInstance(path.join(directory,'config'));projectId=store.addProject(instance.id,'Synthetic',path.join(directory,'project')).id;
  service=new ConfigurationService(store,instance,new FilesystemPolicy(),path.join(directory,'managed'));service.version='2.1.303';changes=new ConfigurationChanges(service);
  write('config/agents/reviewer.md',source);
});
afterEach(()=>{changes.dispose();service.dispose();store.close();fs.rmSync(directory,{recursive:true,force:true});});
it('requires a single-use confirmation, preserves YAML comments and retains a private verified backup',()=>{
  const id=service.scan().agents[0].id,p=propose({action:'edit',id,fields:{description:'Updated fixture'}});
  expect(fs.readFileSync(path.join(directory,'config/agents/reviewer.md'),'utf8')).toBe(source);
  expect(()=>changes.confirm(p.token,false)).toThrow('confirmation_required');
  const result=changes.confirm(p.token,true),updated=fs.readFileSync(path.join(directory,'config/agents/reviewer.md'),'utf8');
  expect(updated).toContain('# keep comment');expect(updated).toContain('custom: keep');expect(updated).toContain('Updated fixture');
  expect(store.database.prepare('SELECT before_text,status FROM config_backups WHERE id=?').get(result.backupId)).toEqual({before_text:source,status:'verified'});
  expect(()=>changes.confirm(p.token,true)).toThrow('proposal_expired');
});
it('refuses stale diffs, replaced junctions, unsafe names and advanced hook changes',()=>{
  const id=service.scan().agents[0].id,p=propose({action:'edit',id,fields:{description:'Changed'}});
  write('config/agents/reviewer.md',source+'concurrent update');expect(()=>changes.confirm(p.token,true)).toThrow('proposal_stale');
  expect(()=>propose({action:'create',scope:'user',slug:'../escape'})).toThrow();
  expect(()=>propose({action:'edit',id,fields:{hooks:{PreToolUse:[]}}})).toThrow('advanced_configuration_read_only');
  const safe=propose({action:'create',scope:'project',projectId,slug:'safe',source:source});
  fs.mkdirSync(path.join(directory,'outside'));fs.mkdirSync(path.join(directory,'project','.claude'));
  fs.symlinkSync(path.join(directory,'outside'),path.join(directory,'project','.claude','agents'),process.platform==='win32'?'junction':'dir');
  expect(()=>changes.confirm(safe.token,true)).toThrow('link_denied');expect(fs.readdirSync(path.join(directory,'outside'))).toEqual([]);
});
it('copies global agents with divergence tracking and targeted deny/default settings mutations',()=>{
  const id=service.scan(projectId).agents[0].id,p=propose({action:'copy',id,projectId,slug:'reviewer'});changes.confirm(p.token,true);
  expect(changes.assignments(projectId)[0].status).toBe('in sync');
  write('config/agents/reviewer.md',source+'Updated global');expect(changes.assignments(projectId)[0].status).toBe('source changed');
  write('project/.claude/agents/reviewer.md',source+'Local update');expect(changes.assignments(projectId)[0].status).toBe('both changed');
  write('project/.claude/settings.local.json',JSON.stringify({env:{SYNTHETIC:'PRIVATE_CANARY'},permissions:{allow:['Read'],deny:['Bash(*)']},custom:{keep:true}}));
  const projectAgent=service.scan(projectId,true).agents.find(item=>item.scope==='project')!;
  const defaultProposal=propose({action:'default',id:projectAgent.id,projectId});expect(JSON.stringify(defaultProposal)).not.toContain('PRIVATE_CANARY');changes.confirm(defaultProposal.token,true);
  const deny=propose({action:'deny',id:projectAgent.id,projectId});changes.confirm(deny.token,true);
  const settings=JSON.parse(fs.readFileSync(path.join(directory,'project/.claude/settings.local.json'),'utf8'));
  expect(settings).toEqual({agent:'reviewer',env:{SYNTHETIC:'PRIVATE_CANARY'},permissions:{allow:['Read'],deny:['Bash(*)','Agent(reviewer)']},custom:{keep:true}});
});
it('creates, duplicates and deletes skills without modifying unrelated files',()=>{
  const create=propose({action:'create',scope:'user',kind:'skill',slug:'fixture',source:'---\nname: fixture\ndescription: Synthetic skill\n---\nSafe instructions'});changes.confirm(create.token,true);
  const id=service.scan(undefined,true).skills[0].id,duplicate=propose({action:'duplicate',id,scope:'project',projectId,slug:'fixture-copy',fields:{name:'fixture-copy'}});changes.confirm(duplicate.token,true);
  const copy=service.scan(projectId,true).skills.find(item=>item.scope==='project')!;changes.confirm(propose({action:'delete',id:copy.id,projectId}).token,true);
  expect(service.scan(projectId,true).skills).toHaveLength(1);expect(fs.existsSync(path.join(directory,'config/skills/fixture/SKILL.md'))).toBe(true);
});
it.runIf(process.platform==='win32')('never writes outside pinned ancestors during a concurrent junction replacement attack',async()=>{
  write('project/.claude/agents/victim.md',source);write('outside/victim.md',source);
  const target=path.join(directory,'project/.claude/agents'),held=path.join(directory,'project/.claude/held'),outside=path.join(directory,'outside');
  const root=service.policy.registerRoot(path.join(directory,'project'),'project');
  const racer=fork(path.resolve('tests/fixtures/junction-racer.mjs'),[target,held,outside],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
  await new Promise<void>(resolve=>racer.once('message',()=>resolve()));
  let report: {attempts:number;swaps:number}|undefined;
  try {for(let attempt=0;attempt<8;attempt++)try{changes.writer.write(root,'.claude/agents/victim.md',fingerprint(source),source+'Inside only');}catch{/* Refusal under active replacement is the safe outcome. */}}
  finally {racer.once('message',value=>{if(value&&typeof value==='object'&&'attempts' in value&&'swaps' in value&&typeof value.attempts==='number'&&typeof value.swaps==='number')report={attempts:value.attempts,swaps:value.swaps};});const closed=new Promise<void>(resolve=>racer.once('exit',()=>resolve()));racer.send({stop:true});await closed;}
  expect(report?.attempts).toBeGreaterThan(0);expect(fs.readFileSync(path.join(outside,'victim.md'),'utf8')).toBe(source);
  expect(fs.readdirSync(outside)).toEqual(['victim.md']);
},20000);
