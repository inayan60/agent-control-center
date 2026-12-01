import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppStore } from '../src/server/db/store';
import { FilesystemPolicy } from '../src/server/filesystem/policy';
import { ConfigurationService } from '../src/server/configuration/service';
import { parseDefinition, updateFrontmatter } from '../src/server/configuration/documents';
import { capabilitiesFor } from '../src/server/claude/capabilities';
import { redactText, redactValue } from '../src/server/security/redaction';
let temporary: string, store: AppStore, service: ConfigurationService, projectId: string;
function write(file: string, text: string) { const target=path.join(temporary,file); fs.mkdirSync(path.dirname(target),{recursive:true}); fs.writeFileSync(target,text); }
beforeEach(() => {
  temporary=fs.mkdtempSync(path.join(os.tmpdir(),'acc-config-'));
  for(const name of ['config','project','managed']) fs.mkdirSync(path.join(temporary,name));
  store=new AppStore(path.join(temporary,'data'));
  const instance=store.activateInstance(path.join(temporary,'config'));
  projectId=store.addProject(instance.id,'Synthetic project',path.join(temporary,'project')).id;
  service=new ConfigurationService(store,instance,new FilesystemPolicy(),path.join(temporary,'managed'));
});
afterEach(()=>{service.dispose();store.close();vi.restoreAllMocks();fs.rmSync(temporary,{recursive:true,force:true});});
const agent=(name:string, extra='')=>`---\nname: ${name}\ndescription: Synthetic fixture\n${extra}---\nSafe body\n`;
describe('configuration discovery',()=>{
  it('resolves recursive agent definitions, deny, defaults and ambiguous same-scope duplicates',()=>{
    write('config/agents/nested/user.md',agent('reviewer'));
    write('project/.claude/agents/project.md',agent('reviewer'));
    write('project/.claude/agents/duplicate1.md',agent('duplicate'));
    write('project/.claude/agents/nested/duplicate2.md',agent('duplicate'));
    write('project/.claude/settings.local.json',JSON.stringify({agent:'reviewer',permissions:{deny:['Agent(reviewer)']}}));
    const snapshot=service.scan(projectId);
    expect(snapshot.agents.filter(item=>item.name==='reviewer').map(item=>item.status)).toEqual(['denied','denied']);
    expect(snapshot.agents.filter(item=>item.name==='duplicate').every(item=>item.status==='ambiguous')).toBe(true);
    expect(snapshot.defaultAgent.status).toBe('denied');
    write('managed/.claude/agents/policy.md',agent('reviewer'));
    write('managed/managed-settings.json',JSON.stringify({agent:'duplicate'}));
    expect(service.scan(projectId,true).defaultAgent.name).toBe('duplicate');
  });
  it('keeps skill precedence distinct and redacts sensitive settings/MCP/header values',()=>{
    write('config/skills/review/SKILL.md','---\nname: review\ndescription: Personal\n---\nInstructions');
    write('project/.claude/skills/review/SKILL.md','---\nname: review\ndescription: Project\n---\nInstructions');
    write('project/.mcp.json',JSON.stringify({mcpServers:{synthetic:{type:'http',url:'https://example.invalid',headers:{Authorization:'Bearer PRIVATE_CANARY'},env:{UNUSUAL:'PRIVATE_CANARY'}}}}));
    write('project/.claude/settings.json',JSON.stringify({env:{NORMAL_NAME:'PRIVATE_CANARY'},hooks:{SubagentStart:[{hooks:[{type:'http',url:'http://127.0.0.1',headers:{'x-custom':'PRIVATE_CANARY'}}]}]}}));
    const snapshot=service.scan(projectId);
    expect(snapshot.skills.find(item=>item.scope==='user')?.status).toBe('effective');
    expect(snapshot.skills.find(item=>item.scope==='project')?.status).toBe('shadowed');
    expect(JSON.stringify(snapshot)).not.toContain('PRIVATE_CANARY');
    expect(snapshot.mcp).toHaveLength(1); expect(snapshot.hooks).toHaveLength(1);
  });
  it('never discovers links, credential files or arbitrary project files',()=>{
    write('outside/secret.md',agent('outside'));
    write('config/.credentials.json','PRIVATE_CANARY');
    write('project/private.md','PRIVATE_CANARY');
    fs.mkdirSync(path.join(temporary,'project','.claude'),{recursive:true});
    fs.symlinkSync(path.join(temporary,'outside'),path.join(temporary,'project','.claude','agents'),process.platform==='win32'?'junction':'dir');
    const snapshot=service.scan(projectId);
    expect(snapshot.agents).toHaveLength(0); expect(JSON.stringify(snapshot)).not.toContain('PRIVATE_CANARY');
  });
  it('does not forward transport secrets from MCP, hooks or inline YAML',()=>{
    const transport={command:'tool --password PRIVATE_COMMAND_CANARY',args:['PRIVATE_ARG_CANARY'],url:'https://user:PRIVATE_USER_CANARY@example.invalid/PRIVATE_PATH_CANARY?auth=PRIVATE_AUTH_CANARY&key=PRIVATE_KEY_CANARY#PRIVATE_FRAGMENT_CANARY'};
    write('project/.mcp.json',JSON.stringify({mcpServers:{synthetic:transport}}));
    write('project/.claude/settings.json',JSON.stringify({hooks:{SubagentStart:[{hooks:[{type:'command',...transport}]}]}}));
    write('project/.claude/agents/transport.md',agent('transport','mcpServers:\n  - synthetic:\n      command: tool --password PRIVATE_INLINE_CANARY\n      url: https://example.invalid/?auth=PRIVATE_INLINE_URL_CANARY\n'));
    const snapshot=service.scan(projectId);
    expect(JSON.stringify(snapshot)).not.toContain('PRIVATE_');
    expect(snapshot.mcp[0].summary).toMatchObject({command:'[CONFIGURED COMMAND]',url:'[CONFIGURED URL]',argumentCount:1});
    expect(snapshot.agents[0].editable).toBe(false);
  });
  it('uses nearest project agent within a repository and keeps inherited locations read-only',()=>{
    fs.mkdirSync(path.join(temporary,'project','.git'));
    fs.mkdirSync(path.join(temporary,'project','nested'));
    write('project/.claude/agents/parent.md',agent('reviewer'));
    write('project/nested/.claude/agents/child.md',agent('reviewer'));
    write('project/.claude/settings.json',JSON.stringify({agent:'parent'}));
    write('project/nested/.claude/settings.json',JSON.stringify({agent:'child'}));
    write('project/.mcp.json',JSON.stringify({mcpServers:{ambiguous:{command:'parent'}}}));
    write('project/nested/.mcp.json',JSON.stringify({mcpServers:{ambiguous:{command:'child'}}}));
    const nested=store.addProject(service.instance.id,'Nested',path.join(temporary,'project','nested'));
    const snapshot=service.scan(nested.id);
    expect(snapshot.agents.filter(item=>item.status==='effective')).toHaveLength(1);
    expect(snapshot.agents.find(item=>item.relativePath.endsWith('child.md'))?.status).toBe('effective');
    expect(snapshot.agents.find(item=>item.relativePath.endsWith('child.md'))?.editable).toBe(true);
    expect(snapshot.agents.find(item=>item.relativePath.endsWith('parent.md'))?.editable).toBe(false);
    expect(snapshot.defaultAgent.name).toBe('child');
    expect(snapshot.mcp.filter(item=>item.effective)).toHaveLength(0);
    expect(snapshot.mcp.every(item=>item.conflict)).toBe(true);
  });
  it('redacts inline YAML environment and arbitrary header values in source as well as parsed fields',()=>{
    write('project/.claude/agents/inline.md',agent('inline','mcpServers:\n  - synthetic:\n      env:\n        ORDINARY: PRIVATE_NESTED_CANARY\nhooks:\n  SubagentStart:\n    - hooks:\n        - type: http\n          headers:\n            x-ordinary: PRIVATE_HEADER_CANARY\n'));
    const snapshot=service.scan(projectId);
    expect(JSON.stringify(snapshot)).not.toContain('PRIVATE_NESTED_CANARY');
    expect(JSON.stringify(snapshot)).not.toContain('PRIVATE_HEADER_CANARY');
    expect(snapshot.agents[0].editable).toBe(false);
  });
  it('discovers CLI-inventoried plugin components only under expected locations',()=>{
    write('config/plugins/cache/synthetic/1.0/agents/nested/review.md',agent('reviewer','permissionMode: plan\n'));
    write('config/plugins/cache/synthetic/1.0/skills/check/SKILL.md','---\nname: check\ndescription: Check fixture\n---\nInstructions');
    write('config/plugins/cache/synthetic/1.0/.mcp.json',JSON.stringify({mcpServers:{pluginServer:{command:'fixture'}}}));
    service.setPlugins([{name:'synthetic',directory:path.join(temporary,'config/plugins/cache/synthetic/1.0')}]);
    const snapshot=service.scan();expect(snapshot.agents[0].name).toBe('synthetic:nested:review');expect(snapshot.agents[0].editable).toBe(false);expect(snapshot.skills).toHaveLength(1);expect(snapshot.mcp[0].scope).toBe('plugin');
    service.setPlugins([{name:'refused',directory:temporary}]);expect(service.scan(undefined,true).agents).toHaveLength(0);
    service.setPlugins([{name:'refused',directory:path.join(temporary,'config/plugins/cache')}]);expect(service.scan(undefined,true).agents).toHaveLength(0);
    write('marketplace/in-place/.claude-plugin/plugin.json',JSON.stringify({name:'in-place'}));
    write('marketplace/in-place/agents/review.md',agent('reviewer'));
    service.setPlugins([{name:'in-place',directory:path.join(temporary,'marketplace/in-place'),inPlace:true}]);expect(service.scan(undefined,true).agents).toHaveLength(0);
    write('config/plugins/marketplaces/local/in-place/agents/review.md',agent('reviewer'));
    service.setPlugins([{name:'in-place',directory:path.join(temporary,'config/plugins/marketplaces/local/in-place'),inPlace:true}]);expect(service.scan(undefined,true).agents[0].scope).toBe('plugin');
  });
  it('resolves MCP whole entries and ignores invalid skills when choosing the fallback',()=>{
    write('config/.claude.json',JSON.stringify({mcpServers:{synthetic:{command:'fixture-user',args:['secret-user']}}}));
    write('project/.mcp.json',JSON.stringify({mcpServers:{synthetic:{type:'http',url:'https://example.invalid',args:['secret-project']}}}));
    write('config/skills/fixture/SKILL.md','---\nname: fixture\ndescription: User\nuser-invocable: not-a-boolean\n---\nInstructions');
    write('project/.claude/skills/fixture/SKILL.md','---\nname: fixture\ndescription: Project\n---\nInstructions');
    const snapshot=service.scan(projectId);
    expect(snapshot.skills.find(item=>item.scope==='project')?.status).toBe('effective');
    expect(snapshot.mcp.filter(item=>item.effective).map(item=>item.scope)).toEqual(['project']);
    expect(JSON.stringify(snapshot.mcp)).not.toContain('secret-user');
  });
  it.runIf(process.platform!=='win32')('does not read the default index for a case-distinct custom instance',()=>{
    vi.spyOn(os,'homedir').mockReturnValue(path.join(temporary,'home'));
    write('home/.claude.json',JSON.stringify({mcpServers:{wrong:{command:'wrong'}}}));
    fs.mkdirSync(path.join(temporary,'home','.CLAUDE'),{recursive:true});
    const custom=store.activateInstance(path.join(temporary,'home','.CLAUDE'));
    const customService=new ConfigurationService(store,custom,new FilesystemPolicy(),path.join(temporary,'managed'));
    try { expect(customService.scan().mcp).toEqual([]); } finally { customService.dispose(); }
  });
});
it('validates schema, typo hints, custom models, old capabilities and preserves YAML comments/unknown fields',()=>{
  const source=agent('reviewer','# keep this\nmodel: gateway-model\npermissonMode: plan\ncustom: retained\n');
  const parsed=parseDefinition(source,'agent','', '2.1.100');
  expect(parsed.issues.some(issue=>issue.message.includes('permissionMode'))).toBe(true);
  expect(parsed.issues.some(issue=>issue.field==='model' && issue.classification==='warning')).toBe(true);
  const updated=updateFrontmatter(source,{description:'Changed'});
  expect(updated).toContain('# keep this'); expect(updated).toContain('custom: retained'); expect(updated).toContain('Safe body');
  expect(parseDefinition(agent('-invalid'),'agent','').issues.some(issue=>issue.classification==='invalid')).toBe(true);
  expect(parseDefinition(agent('valid','autoCompactWindow: 100000\n'),'agent','','2.1.100').issues.some(issue=>issue.classification==='unsupported-by-current-version')).toBe(true);
  expect(capabilitiesFor('2.1.294').supportsHookOnFailure).toBe(false);
  expect(capabilitiesFor('2.1.303').supportsHookOnFailure).toBe(true);
  expect(redactText('token=PRIVATE_VALUE')).not.toContain('PRIVATE_VALUE');
  expect(JSON.stringify(redactValue({password:'PRIVATE_VALUE'}))).not.toContain('PRIVATE_VALUE');
});
