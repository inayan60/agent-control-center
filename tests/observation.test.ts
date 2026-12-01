import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentControlRuntime } from '../src/server/runtime/runtime';
import { observationInput } from '../src/server/observation/service';
import { transcriptReference } from '../src/server/history/references';
let root:string,owner:AgentControlRuntime,projectId:string;
const token='a'.repeat(64);
function write(relative:string,text:string){const file=path.join(root,relative);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);return fs.realpathSync.native(file);}
function request(body:object,headers:Record<string,string>={}){return new Request(`http://127.0.0.1:3000/api/hooks?instance=${owner.instance.id}`,{method:'POST',headers:{host:'127.0.0.1:3000','content-type':'application/json','x-acc-hook-token':token,...headers},body:JSON.stringify(body)});}
function enabled(){owner.store.database.prepare('INSERT INTO app_settings VALUES (?,?)').run(`observationEnabled:${owner.instance.id}`,'true');}
const payload=(cwd:string)=>({hook_event_name:'SubagentStart',session_id:'fixture-session',agent_id:'fixture-agent',agent_type:'Explore',cwd});
beforeEach(()=>{root=fs.mkdtempSync(path.join(os.tmpdir(),'acc-observation-'));for(const folder of ['config','project','managed'])fs.mkdirSync(path.join(root,folder));vi.stubEnv('ACC_OBSERVATION_TOKEN',token);vi.stubEnv('ACC_MANAGED_DIR',path.join(root,'managed'));owner=new AgentControlRuntime(path.join(root,'data'),path.join(root,'config'));owner.configuration.version='2.1.303';projectId=owner.store.addProject(owner.instance.id,'Synthetic',path.join(root,'project')).id;});
afterEach(()=>{owner.dispose();vi.unstubAllEnvs();fs.rmSync(root,{recursive:true,force:true});});
it('requires token authentication without Origin and persists only whitelisted metadata with teammate upsert',async()=>{
  enabled();const event={...payload(path.join(root,'project')),prompt:'PRIVATE_PROMPT_CANARY',last_assistant_message:'PRIVATE_MESSAGE_CANARY',tool_output:'PRIVATE_OUTPUT_CANARY',extensions:{secret:'PRIVATE_EXTENSION_CANARY'}};
  await expect(owner.observation.receive(request(event,{'x-acc-hook-token':'invalid'}))).rejects.toThrow('hook_auth_denied');
  await owner.observation.receive(request(event));await owner.observation.receive(request(event));
  let status=owner.observation.status();expect(status.nodes).toHaveLength(1);expect(status.nodes[0].projectId).toBe(projectId);expect(JSON.stringify(status)).not.toContain('PRIVATE_');expect(JSON.stringify(status)).not.toContain(token);
  await owner.observation.receive(request({...event,hook_event_name:'SubagentStop'}));status=owner.observation.status();expect(status.nodes[0].status).toBe('observed-stopped');expect(status.nodes[0].stoppedAt).not.toBeNull();
  await owner.observation.receive(request(event));expect(owner.observation.status().nodes[0].status).toBe('observed-active');expect(owner.observation.status().nodes[0].stoppedAt).toBeNull();
  const stored=JSON.stringify(owner.store.database.prepare('SELECT * FROM observed_agents').all());expect(stored).not.toContain('PRIVATE_');expect(stored).not.toContain('cwd');
});
it('accepts only expected transcript references and never reads their content',async()=>{
  enabled();const parent=write('config/projects/synthetic/fixture-session.jsonl','PRIVATE_TRANSCRIPT_CANARY'),agent=write('config/projects/synthetic/fixture-session/subagents/agent-fixture-agent.jsonl','PRIVATE_TRANSCRIPT_CANARY');
  const read=vi.spyOn(owner.filesystem,'readText');await owner.observation.receive(request({...payload(path.join(root,'project')),transcript_path:parent,agent_transcript_path:agent}));expect(read).not.toHaveBeenCalled();
  expect(owner.observation.status().nodes[0].agentTranscript).toContain('subagents/agent-fixture-agent.jsonl');
  const outside=write('outside.jsonl','PRIVATE_OUTSIDE_CANARY');expect(transcriptReference(owner.filesystem,owner.instance.canonicalPath,outside,'fixture-session')).toBeNull();
  fs.mkdirSync(path.join(root,'outside'));fs.symlinkSync(path.join(root,'outside'),path.join(root,'config/projects/linked'),process.platform==='win32'?'junction':'dir');expect(transcriptReference(owner.filesystem,owner.instance.canonicalPath,path.join(root,'config/projects/linked/fixture-session.jsonl'),'fixture-session')).toBeNull();
});
it('proposes opt-in hooks with env references and confirmation, preserves unrelated config and removes idempotently',()=>{
  const settings=write('project/.claude/settings.local.json',JSON.stringify({env:{SYNTHETIC:'PRIVATE_ENV_CANARY'},hooks:{SubagentStart:[{matcher:'Custom',hooks:[{type:'command',command:'synthetic-only'}]}]},custom:true}));
  const proposal=owner.observation.handle(observationInput.parse({intent:'prepare',projectId})) as {token:string;after:string};expect(proposal.after).not.toContain(token);expect(proposal.after).not.toContain('PRIVATE_ENV_CANARY');expect(owner.observation.enabled).toBe(false);
  owner.observation.handle(observationInput.parse({intent:'confirm',token:proposal.token,confirmed:true}));expect(owner.observation.enabled).toBe(true);
  const actual=JSON.parse(fs.readFileSync(settings,'utf8'));expect(actual.env.SYNTHETIC).toBe('PRIVATE_ENV_CANARY');expect(actual.custom).toBe(true);expect(actual.hooks.SubagentStart).toHaveLength(2);expect(actual.hooks.SubagentStop[0].hooks[0]).toEqual({type:'http',url:`http://127.0.0.1:3000/api/hooks?instance=${owner.instance.id}`,timeout:2,headers:{'x-acc-hook-token':'$ACC_OBSERVATION_TOKEN'},allowedEnvVars:['ACC_OBSERVATION_TOKEN'],onFailure:'continue'});expect(actual.hooks.PreToolUse).toBeUndefined();
  vi.stubEnv('ACC_PORT','3139');const again=owner.observation.handle(observationInput.parse({intent:'prepare',projectId})) as {token:string};owner.observation.handle(observationInput.parse({intent:'confirm',token:again.token,confirmed:true}));expect(JSON.parse(fs.readFileSync(settings,'utf8')).hooks.SubagentStart).toHaveLength(2);expect(JSON.parse(fs.readFileSync(settings,'utf8')).hooks.SubagentStop[0].hooks[0].url).toContain(':3139/');vi.stubEnv('ACC_PORT','3000');
  const remove=owner.observation.handle(observationInput.parse({intent:'prepare',projectId,remove:true})) as {token:string};owner.observation.handle(observationInput.parse({intent:'confirm',token:remove.token,confirmed:true}));expect(JSON.parse(fs.readFileSync(settings,'utf8')).hooks.SubagentStart[0].hooks[0].command).toBe('synthetic-only');
});
it('binds opt-in and hook endpoint to the active instance even when the environment token is reused',async()=>{
  enabled();const previous=owner.instance.id,oldRequest=request(payload(path.join(root,'project')));
  owner.dispose();fs.mkdirSync(path.join(root,'other-config'));owner=new AgentControlRuntime(path.join(root,'data'),path.join(root,'other-config'));
  expect(owner.instance.id).not.toBe(previous);expect(owner.observation.enabled).toBe(false);
  enabled();await expect(owner.observation.receive(oldRequest)).rejects.toThrow('hook_instance_denied');expect(owner.observation.status().nodes).toEqual([]);
});
it('has a bounded receiver, disabled no-op and version-aware fail-open configuration',async()=>{
  await owner.observation.receive(request(payload(path.join(root,'project'))));expect(owner.observation.status().nodes).toEqual([]);
  enabled();await expect(owner.observation.receive(request({...payload(root),prompt:'x'.repeat(70000)}))).rejects.toThrow('body_too_large');
  const snapshot=owner.configuration.scan(projectId,true);vi.spyOn(owner.configuration,'scan').mockReturnValue({...snapshot,capabilities:{...snapshot.capabilities,supportsHookOnFailure:false}});
  const proposal=owner.observation.handle(observationInput.parse({intent:'prepare',projectId})) as {token:string};owner.observation.handle(observationInput.parse({intent:'confirm',token:proposal.token,confirmed:true}));
  expect(fs.readFileSync(path.join(root,'project/.claude/settings.local.json'),'utf8')).not.toContain('onFailure');
});
