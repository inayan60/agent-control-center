import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClaudeClient,resolveLauncher } from '../src/server/claude/client';
import { parseSessions } from '../src/server/claude/sessions';
import { ClaudeSessionPoller } from '../src/server/live/poller';
import { AgentControlRuntime } from '../src/server/runtime/runtime';
import { liveInput } from '../src/server/live/control';
import { sessionInProject } from '../src/lib/project-scope';
let root:string,client:ClaudeClient,owner:AgentControlRuntime|undefined;
beforeEach(()=>{root=fs.mkdtempSync(path.join(os.tmpdir(),'acc-live-'));client=new ClaudeClient({executable:process.execPath,prefix:[path.resolve('tests/fixtures/fake-claude.mjs')],native:true},root);vi.stubEnv('ACC_TESTING','1');});
afterEach(()=>{owner?.dispose();owner=undefined;client.dispose();vi.unstubAllEnvs();fs.rmSync(root,{recursive:true,force:true});});
const fixture=(cwd:string)=>[{id:'fixture-safe',kind:'background',startedAt:1700000000000,cwd,state:'working',status:'busy',name:'Synthetic task'}];
it('preserves source states, distinguishes needs-input/idle/completed and ignores unknown keys',()=>{
  const base=fixture(root)[0];const rows=parseSessions(JSON.stringify([{...base,state:'blocked',waitingFor:'input needed',prompt:'PRIVATE_CANARY'},{...base,id:'idle',status:'idle'},{...base,id:'done',state:'done',status:undefined},{...base,id:'unsafe && command',state:'future-state',status:'future-status'}]));
  expect(rows.map(item=>item.displayState)).toEqual(['Needs input','Idle','Completed','Unknown']);expect(rows.at(-1)?.actionable).toBe(false);expect(JSON.stringify(rows)).not.toContain('PRIVATE_CANARY');
  expect(sessionInProject('/work/Project','/work/project',false)).toBe(false);expect(sessionInProject('/work/project-other','/work/project',false)).toBe(false);expect(sessionInProject('C:\\work\\Project\\.claude\\worktrees\\one','c:\\work\\project',true)).toBe(true);
});
it('resumes after unsubscribe/resubscribe while the previous poll is still aborting',async()=>{
  let release:()=>void=()=>{},entered:()=>void=()=>{};
  const prepared=new Promise<void>(resolve=>{entered=resolve;}),waiting=new Promise<void>(resolve=>{release=resolve;});
  let calls=0;const poller=new ClaudeSessionPoller(()=>client,async()=>{calls++;entered();if(calls===1)await waiting;return '2.1.303';},60000);
  const first=poller.subscribe(()=>{});await prepared;first();
  const resumed=new Promise<void>(resolve=>{const unsubscribe=poller.subscribe(value=>{if(value.lastSuccess){unsubscribe();resolve();}});});
  release();await resumed;expect(calls).toBe(2);expect(poller.snapshot.stale).toBe(false);poller.dispose();
});
it('shares in-flight polls, preserves stale snapshots and suspends when subscribers leave',async()=>{
  fs.writeFileSync(path.join(root,'fixture-sessions.json'),JSON.stringify(fixture(root)));
  const poller=new ClaudeSessionPoller(()=>client,async()=> '2.1.303',60000),first=vi.fn(),second=vi.fn();
  const a=poller.subscribe(first),b=poller.subscribe(second);const active=poller.refresh();expect(poller.refresh()).toBe(active);await active;
  expect(poller.snapshot.sessions).toHaveLength(1);
  fs.writeFileSync(path.join(root,'fixture-fail-poll'),'synthetic');await poller.refresh();expect(poller.snapshot.stale).toBe(true);expect(poller.snapshot.sessions).toHaveLength(1);
  a();b();const count=fs.readFileSync(path.join(root,'fixture-invocations.jsonl'),'utf8').split('\n').filter(Boolean).length;await new Promise(resolve=>setTimeout(resolve,25));expect(fs.readFileSync(path.join(root,'fixture-invocations.jsonl'),'utf8').split('\n').filter(Boolean)).toHaveLength(count);poller.dispose();
});
it('delivers every adversarial prompt as one literal native argv or refuses it, and never uses cmd shims',async()=>{
  const prompts=['& calc','&& calc','| calc','|| calc','^','"',"'",'%PATH%','!PATH!',';','>','<','(',')','a\rb','a\nb'];
  for(const prompt of prompts)await client.dispatch({cwd:root,prompt});
  const calls=fs.readFileSync(path.join(root,'fixture-invocations.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  expect(calls.map(call=>call.args)).toEqual(prompts.map(prompt=>['--bg','--permission-mode','default',prompt]));
  expect(calls.every(call=>call.cwd.toLowerCase()===fs.realpathSync.native(root).toLowerCase())).toBe(true);
  await expect(client.dispatch({cwd:root,prompt:'-option'})).rejects.toThrow('leading_hyphen_transport_unverified');
  const shim=path.join(root,'claude.cmd');fs.writeFileSync(shim,'@echo unsafe');vi.stubEnv('ACC_CLAUDE_EXECUTABLE',shim);expect(resolveLauncher()).toBeNull();
  const unsafe=new ClaudeClient({executable:shim,prefix:[],native:false},root);await expect(unsafe.dispatch({cwd:root,prompt:'& calc'})).rejects.toThrow('dispatch_native_launcher_required');unsafe.dispose();
});
it('requires a reviewed action, refuses changed session state and maps workspace trust without auto-acceptance',async()=>{
  vi.stubEnv('ACC_FAKE_CLAUDE',path.resolve('tests/fixtures/fake-claude.mjs'));vi.stubEnv('ACC_MANAGED_DIR',path.join(root,'managed'));fs.mkdirSync(path.join(root,'managed'));
  owner=new AgentControlRuntime(path.join(root,'data'),root);const project=owner.store.addProject(owner.instance.id,'Synthetic',root);
  fs.writeFileSync(path.join(root,'fixture-sessions.json'),JSON.stringify(fixture(root)));await owner.poller.refresh();
  const key=owner.poller.snapshot.sessions[0].key;
  const proposal=await owner.control.handle(liveInput.parse({intent:'prepare',action:'stop',key})) as {token:string};
  expect(JSON.parse(fs.readFileSync(path.join(root,'fixture-sessions.json'),'utf8'))[0].state).toBe('working');
  owner.poller.snapshot.sessions[0].state='blocked';await expect(owner.control.handle(liveInput.parse({intent:'confirm',token:proposal.token,confirmed:true}))).rejects.toThrow('session_changed');
  const dispatch=await owner.control.handle(liveInput.parse({intent:'dispatch',projectId:project.id,prompt:'Synthetic safe task'})) as {token:string};
  fs.writeFileSync(path.join(root,'fixture-untrusted'),'synthetic');await expect(owner.control.handle(liveInput.parse({intent:'confirm',token:dispatch.token,confirmed:true}))).rejects.toThrow('workspace_not_trusted');
  expect(JSON.parse(fs.readFileSync(path.join(root,'fixture-sessions.json'),'utf8'))).toHaveLength(1);
  const logs=await client.logs('fixture-safe');expect(logs).toContain('<script>');expect(logs).not.toContain('PRIVATE_FIXTURE_TOKEN');
});
