import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { stringify } from 'yaml';
import { AppError } from '../errors';
import { ConfigurationService } from './service';
import { ConfigurationWriter } from '../filesystem/writer';
import type { RootCapability } from '../filesystem/policy';
import { fingerprint, parseDefinition, updateFrontmatter } from './documents';
import { redactText, redactValue } from '../security/redaction';
import type { DefinitionKind } from '@/types/configuration';

const slug=z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export const changeSchema=z.object({
  action:z.enum(['create','edit','duplicate','copy','delete','deny','default']),
  kind:z.enum(['agent','skill']).default('agent'),id:z.string().max(64).optional(),projectId:z.string().uuid().optional(),
  scope:z.enum(['user','project']).default('project'),slug:slug.optional(),source:z.string().max(12000).optional(),
  fields:z.record(z.string(),z.unknown()).optional(),denied:z.boolean().optional(),
}).strict();
export type ChangeInput=z.infer<typeof changeSchema>;
export interface ChangeProposal {token:string;action:string;target:string;before:string;after:string;expiresAt:string;issues:ReturnType<typeof parseDefinition>['issues']}
type Pending={view:ChangeProposal;root:RootCapability;relative:string;beforeFingerprint:string|null;after:string|null;projectId?:string;assignment?:{sourcePath:string;sourceFingerprint:string};afterCommit?:()=>void};
export class ConfigurationChanges {
  private proposals=new Map<string,Pending>();
  readonly writer:ConfigurationWriter;
  constructor(readonly configuration:ConfigurationService) {this.writer=new ConfigurationWriter(configuration.policy,configuration.store,configuration.instance.id);}
  dispose(){this.proposals.clear();}
  proposeLocalSettings(projectId:string,action:string,mutate:(settings:Record<string,unknown>)=>void,afterCommit?:()=>void) {
    const project=this.configuration.store.listProjects(this.configuration.instance.id).find(item=>item.id===projectId);
    if(!project)throw new AppError('project_missing',404);
    if(this.proposals.size>=64)throw new AppError('too_many_proposals',429);
    const root=this.configuration.policy.registerRoot(project.canonicalPath,'project'),relative='.claude/settings.local.json',before=this.writer.current(root,relative);
    let settings:Record<string,unknown>={};if(before!==null)try{settings=JSON.parse(before);if(!settings||Array.isArray(settings)||typeof settings!=='object')throw new Error();}catch{throw new AppError('invalid_settings');}
    mutate(settings);const after=JSON.stringify(settings,null,2)+'\n',token=randomUUID();
    const view:ChangeProposal={token,action,target:this.configuration.policy.authorize(root,relative,'write'),before:this.safe(before||''),after:this.safe(after),expiresAt:new Date(Date.now()+5*60000).toISOString(),issues:[]};
    this.proposals.set(token,{view,root,relative,beforeFingerprint:before===null?null:fingerprint(before),after,projectId,afterCommit});return view;
  }
  propose(input:ChangeInput):ChangeProposal {
    for(const [token,proposal] of this.proposals)if(Date.parse(proposal.view.expiresAt)<Date.now())this.proposals.delete(token);
    if(this.proposals.size>=64)throw new AppError('too_many_proposals',429);
    const config=this.configuration, record=input.id?config.getRecord(input.id,input.projectId):null;
    const project=input.projectId?config.store.listProjects(config.instance.id).find(item=>item.id===input.projectId):null;
    if(input.projectId&&!project)throw new AppError('project_missing',404);
    const kind=record?.view.kind||input.kind;
    let root:RootCapability,relative:string,after:string|null,assignment:Pending['assignment'];
    if(['deny','default'].includes(input.action)) {
      if(!project||!record||kind!=='agent')throw new AppError('project_agent_required');
      if(record.view.status==='invalid'||record.view.status==='ambiguous')throw new AppError('invalid_definition');
      if(input.action==='default' && (!config.scan(project.id).capabilities.supportsAgentSetting||record.view.status!=='effective'||record.view.fields.permissionMode==='bypassPermissions'))throw new AppError('default_agent_unavailable');
      root=config.policy.registerRoot(project.canonicalPath,'project');relative='.claude/settings.local.json';
      const before=this.writer.current(root,relative);
      let settings:Record<string,unknown>={};
      if(before!==null)try{settings=JSON.parse(before);if(!settings||Array.isArray(settings)||typeof settings!=='object')throw new Error();}catch{throw new AppError('invalid_settings');}
      if(input.action==='default')settings.agent=record.view.name;
      else {
        const permissions=settings.permissions;
        if(permissions!==undefined && (!permissions||Array.isArray(permissions)||typeof permissions!=='object'))throw new AppError('invalid_settings');
        const current=(permissions||{}) as Record<string,unknown>;
        if(current.deny!==undefined&&(!Array.isArray(current.deny)||!current.deny.every(item=>typeof item==='string')))throw new AppError('invalid_settings');
        if(/[()\r\n]/.test(record.view.name))throw new AppError('invalid_agent_rule');
        const rule=`Agent(${record.view.name})`, deny=(current.deny||[]) as string[];
        settings.permissions={...current,deny:input.denied===false?deny.filter(item=>item!==rule):[...new Set([...deny,rule])]};
      }
      after=JSON.stringify(settings,null,2)+'\n';
    } else if(input.action==='edit'||input.action==='delete') {
      if(!record?.view.editable)throw new AppError('definition_read_only',403);
      root=record.root;relative=record.relative;after=input.action==='delete'?null:this.content(input,record.raw,kind);
    } else {
      if(input.action!=='create' && !record)throw new AppError('definition_missing',404);
      if(record && !record.view.editable)throw new AppError('definition_read_only',403);
      if(input.action==='copy'&&(!project||record?.view.scope!=='user'||kind!=='agent'))throw new AppError('global_agent_required');
      const scope=input.action==='copy'?'project':input.scope;
      if(scope==='project'&&!project)throw new AppError('project_required');
      root=config.policy.registerRoot(scope==='project'?project!.canonicalPath:config.instance.canonicalPath,scope==='project'?'project':'instance');
      if(!input.slug)throw new AppError('name_required');
      relative=`${scope==='project'?'.claude/':''}${kind==='agent'?`agents/${input.slug}.md`:`skills/${input.slug}/SKILL.md`}`;
      if(this.writer.current(root,relative)!==null)throw new AppError('target_exists',409);
      after=this.content(input,record?.raw||`---\nname: ${input.slug}\ndescription: Describe when to use this ${kind}\n---\n`,kind);
      if(input.action==='copy' && record)assignment={sourcePath:record.view.sourcePath,sourceFingerprint:fingerprint(record.raw)};
    }
    const before=this.writer.current(root,relative),parsed=after===null||['deny','default'].includes(input.action)?null:parseDefinition(after,kind,path.basename(path.dirname(relative)),config.version);
    if(parsed?.issues.some(issue=>['invalid','conflict','unsupported-by-current-version'].includes(issue.classification)))throw new AppError('definition_validation_failed');
    if(parsed) {
      const old=parseDefinition(record?.raw||'',kind,'');
      for(const key of ['hooks','mcpServers'])if(JSON.stringify(parsed.fields[key])!==JSON.stringify(old.fields[key]))throw new AppError('advanced_configuration_read_only',403);
      if(parsed.fields.permissionMode==='bypassPermissions'&&old.fields.permissionMode!=='bypassPermissions')throw new AppError('unsafe_permission_mode',403);
    }
    const token=randomUUID(),view:ChangeProposal={token,action:input.action,target:path.join(/* turbopackIgnore: true */ root.canonicalPath,relative),before:this.safe(before||''),after:this.safe(after||''),expiresAt:new Date(Date.now()+5*60*1000).toISOString(),issues:parsed?.issues||[]};
    this.proposals.set(token,{view,root,relative,beforeFingerprint:before===null?null:fingerprint(before),after,projectId:project?.id,assignment});return view;
  }
  private safe(source:string) {
    // JSON settings may contain arbitrary env/header values; previews mask all of them structurally.
    try{return JSON.stringify(redactValue(JSON.parse(source)),null,2);}catch{
      const parsed=parseDefinition(source,'skill','preview'),fields=redactValue(parsed.fields);
      if(parsed.hasFrontmatter&&JSON.stringify(fields)!==JSON.stringify(parsed.fields))return `---\n${stringify(fields)}---\n${redactText(parsed.body)}`;
      return redactText(source);
    }
  }
  private content(input:ChangeInput,original:string,kind:DefinitionKind) {
    const source=input.source??original;
    if(input.source!==undefined&&input.fields)throw new AppError('choose_one_editor');
    if(input.fields) {
      const before=parseDefinition(original,kind,'');
      // Editing a form updates only requested keys; unknown fields and YAML comments survive.
      if(before.issues.some(issue=>issue.classification==='invalid'))throw new AppError('invalid_source');
      return updateFrontmatter(original,input.fields);
    }
    return source;
  }
  confirm(token:string,confirmed:boolean) {
    if(!confirmed)throw new AppError('confirmation_required',403);
    const pending=this.proposals.get(token);this.proposals.delete(token);
    if(!pending||Date.parse(pending.view.expiresAt)<Date.now())throw new AppError('proposal_expired',409);
    if(pending.projectId&&!this.configuration.store.listProjects(this.configuration.instance.id).some(project=>project.id===pending.projectId))throw new AppError('project_missing',404);
    const result=this.writer.write(pending.root,pending.relative,pending.beforeFingerprint,pending.after);
    if(pending.assignment) {
      const a=pending.assignment;
      this.configuration.store.database.prepare('INSERT INTO agent_assignments VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(project_id,target_path) DO UPDATE SET source_path=excluded.source_path,source_fingerprint=excluded.source_fingerprint,project_fingerprint=excluded.project_fingerprint,copied_at=excluded.copied_at,last_known_source_fingerprint=excluded.last_known_source_fingerprint').run(randomUUID(),pending.projectId,a.sourcePath,pending.view.target,a.sourceFingerprint,fingerprint(pending.after!),new Date().toISOString(),a.sourceFingerprint);
    }
    pending.afterCommit?.();this.configuration.invalidate();return result;
  }
  assignments(projectId:string) {
    const snapshot=this.configuration.scan(projectId,true);
    const rows=this.configuration.store.database.prepare('SELECT source_path AS sourcePath,target_path AS targetPath,source_fingerprint AS sourceFingerprint,project_fingerprint AS projectFingerprint,copied_at AS copiedAt FROM agent_assignments WHERE project_id=?').all(projectId) as {sourcePath:string;targetPath:string;sourceFingerprint:string;projectFingerprint:string;copiedAt:string}[];
    return rows.map(row=>{const source=snapshot.agents.find(item=>item.sourcePath===row.sourcePath),target=snapshot.agents.find(item=>item.sourcePath===row.targetPath);if(source)this.configuration.store.database.prepare('UPDATE agent_assignments SET last_known_source_fingerprint=? WHERE project_id=? AND target_path=?').run(source.fingerprint,projectId,row.targetPath);return {...row,lastKnownSourceFingerprint:source?.fingerprint||null,status:!source?'source missing':!target?'copy missing':target.fingerprint!==row.projectFingerprint?(source.fingerprint!==row.sourceFingerprint?'both changed':'project modified'):source.fingerprint!==row.sourceFingerprint?'source changed':'in sync'};});
  }
}
