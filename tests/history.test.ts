import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentControlRuntime } from '../src/server/runtime/runtime';
import { parseTranscript } from '../src/server/history/parser';
let root:string,owner:AgentControlRuntime,projectId:string;
function write(relative:string,text:string){const file=path.join(root,relative);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);return file;}
function transcript(text='Synthetic needlefixture text'){return JSON.stringify({type:'user',sessionId:'fixture-session',cwd:fs.realpathSync.native(path.join(root,'project')),timestamp:'2026-10-20T00:00:00Z',message:{role:'user',content:text}})+'\n';}
beforeEach(()=>{root=fs.mkdtempSync(path.join(os.tmpdir(),'acc-history-'));for(const folder of ['config','project','managed'])fs.mkdirSync(path.join(root,folder));vi.stubEnv('ACC_MANAGED_DIR',path.join(root,'managed'));owner=new AgentControlRuntime(path.join(root,'data'),path.join(root,'config'));projectId=owner.store.addProject(owner.instance.id,'Synthetic',path.join(root,'project')).id;});
afterEach(()=>{owner.dispose();vi.unstubAllEnvs();fs.rmSync(root,{recursive:true,force:true});});
it('indexes only metadata by default within documented locations, separates subagents and resolves known project metadata',async()=>{
  write('config/projects/synthetic/fixture-session.jsonl',transcript('secret=PRIVATE_HISTORY_CANARY'));
  write('config/projects/synthetic/fixture-session/subagents/agent-fixture.jsonl',transcript());
  write('config/.credentials.json','PRIVATE_CREDENTIAL_CANARY');write('config/jobs/private.jsonl','PRIVATE_JOB_CANARY');write('outside/escape.jsonl','PRIVATE_OUTSIDE_CANARY');
  fs.symlinkSync(path.join(root,'outside'),path.join(root,'config/projects/linked'),process.platform==='win32'?'junction':'dir');
  await owner.history.refresh(true);const snapshot=owner.history.list({projectId});
  expect(snapshot.entries).toHaveLength(2);expect(snapshot.entries.map(item=>item.kind).sort()).toEqual(['session','subagent']);expect(snapshot.contentIndexing).toBe(false);
  expect(owner.store.database.prepare('SELECT count(*) AS n FROM history_fts').get()).toEqual({n:0});expect(JSON.stringify(owner.store.database.prepare('SELECT * FROM history_index').all())).not.toContain('PRIVATE_');
  expect(()=>owner.history.list({query:'needlefixture',content:true})).toThrow('content_search_disabled');
});
it('parses defensive text/tool blocks with redaction and renders unknown events as metadata only',()=>{
  const parsed=parseTranscript([transcript('Authorization: Bearer PRIVATE_TOKEN <script>alert(1)</script>'),JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',name:'Read',input:{password:'PRIVATE_INPUT_CANARY',headers:{ordinary:'PRIVATE_HEADER_CANARY'}}}]}}),JSON.stringify({type:'future-event',prompt:'PRIVATE_UNKNOWN_CANARY'}),'not valid JSON'].join('\n'));
  expect(parsed.events.some(item=>item.text.includes('<script>'))).toBe(true);expect(JSON.stringify(parsed.events)).not.toContain('PRIVATE_');expect(parsed.malformed).toBe(1);expect(parsed.unknown).toBe(1);
});
it('requires explicit opt-in before redacted FTS, updates changed sources and removes stale content',async()=>{
  const file=write('config/projects/synthetic/fixture-session.jsonl',transcript('Synthetic needlefixture secret=PRIVATE_FTS_CANARY'));
  await owner.history.maintain('enable-fts');expect(owner.history.list({query:'needlefixture',content:true}).entries).toHaveLength(1);
  const indexed=JSON.stringify(owner.store.database.prepare('SELECT * FROM history_fts').all());expect(indexed).toContain('needlefixture');expect(indexed).not.toContain('PRIVATE_FTS_CANARY');expect(indexed).not.toContain('"message"');
  fs.writeFileSync(file,transcript('Replacement synthetic content'));await owner.history.refresh(true);expect(owner.history.list({query:'needlefixture',content:true}).entries).toHaveLength(0);
  fs.unlinkSync(file);await owner.history.refresh(true);expect(owner.history.list().entries).toHaveLength(0);expect(owner.store.database.prepare('SELECT count(*) AS n FROM history_fts').get()).toEqual({n:0});
  await owner.history.maintain('disable-fts');expect(owner.history.contentIndexing).toBe(false);
});
it('reads bounded pages beyond one MiB and detects a changed source rather than mixing versions',async()=>{
  const lines=Array.from({length:40},(_,index)=>transcript(`Synthetic ${index} `+'x'.repeat(30000))).join('');const file=write('config/projects/synthetic/fixture-session.jsonl',lines);
  await owner.history.refresh(true);const entry=owner.history.list().entries[0];expect(entry.size).toBeGreaterThan(1024*1024);
  let offset:number|null=0,count=0;while(offset!==null){const page=await owner.history.read(entry.id,offset,entry.fingerprint);count+=page.events.length;offset=page.nextOffset;}
  expect(count).toBe(40);await owner.history.maintain('enable-fts');expect(owner.history.list().entries[0].contentPartial).toBe(true);
  fs.writeFileSync(file,lines+'\n');await owner.history.refresh(true);await expect(owner.history.read(entry.id,256,entry.fingerprint)).rejects.toThrow('transcript_changed');
});
it('clear/rebuild/retention operate only on app indexes and content consent is scoped to the instance',async()=>{
  const file=write('config/projects/synthetic/fixture-session.jsonl',transcript());await owner.history.maintain('enable-fts');const firstId=owner.instance.id;
  await owner.history.maintain('clear');expect(owner.history.list().entries).toHaveLength(0);expect(owner.history.metadataIndexing).toBe(false);expect(fs.existsSync(file)).toBe(true);
  await owner.history.maintain('rebuild');expect(owner.history.list().entries).toHaveLength(1);
  const old=new Date(Date.now()-60*86400000);fs.utimesSync(file,old,old);await owner.history.maintain('cleanup',1);expect(owner.history.list().entries).toHaveLength(0);expect(fs.existsSync(file)).toBe(true);
  await owner.history.maintain('cleanup',90);expect(owner.history.list().entries).toHaveLength(1);
  owner.dispose();fs.mkdirSync(path.join(root,'other-config'));owner=new AgentControlRuntime(path.join(root,'data'),path.join(root,'other-config'));expect(owner.history.contentIndexing).toBe(false);await owner.history.maintain('clear');
  expect(owner.store.database.prepare('SELECT count(*) AS n FROM history_index WHERE instance_id=?').get(firstId)).toEqual({n:1});
});
