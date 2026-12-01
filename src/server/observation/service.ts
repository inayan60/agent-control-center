import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { AgentControlRuntime } from '../runtime/runtime';
import { AppError } from '../errors';
import { allowedHost,readJson } from '../security/http';
import { canonicalDirectory,isWithin,validateAbsolutePath } from '../filesystem/policy';
import { transcriptReference } from '../history/references';
import type { ObservationStatus,ObservedAgentNode } from '@/types/observation';

const identifier=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/);
const payload=z.object({hook_event_name:z.enum(['SubagentStart','SubagentStop']),session_id:identifier,agent_id:identifier,agent_type:z.string().max(256).regex(/^[A-Za-z0-9_.:-]*$/),cwd:z.string().max(4096).optional(),transcript_path:z.string().max(4096).optional(),agent_transcript_path:z.string().max(4096).optional()});
export const observationInput=z.discriminatedUnion('intent',[
  z.object({intent:z.literal('prepare'),projectId:z.string().uuid(),remove:z.boolean().default(false)}).strict(),
  z.object({intent:z.literal('confirm'),token:z.string().uuid(),confirmed:z.literal(true)}).strict(),
  z.object({intent:z.literal('disable'),confirmed:z.literal(true)}).strict(),
]);
export class ObservationService {
  private budget={start:Date.now(),count:0};
  constructor(readonly owner:AgentControlRuntime){}
  private token(){const token=process.env.ACC_OBSERVATION_TOKEN;return token&&/^[a-f0-9]{64}$/.test(token)?token:null;}
  private get enabledKey(){return `observationEnabled:${this.owner.instance.id}`;}
  private setEnabled(enabled:boolean){this.owner.store.database.prepare('INSERT INTO app_settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(this.enabledKey,String(enabled));}
  get enabled(){return Boolean(this.token())&&(this.owner.store.database.prepare('SELECT value FROM app_settings WHERE key=?').get(this.enabledKey) as {value?:string}|undefined)?.value==='true';}
  private ownedHook(hook:Record<string,unknown>) {
    if(hook.type!=='http'||(hook.headers as Record<string,unknown>|undefined)?.['x-acc-hook-token']!=='$ACC_OBSERVATION_TOKEN'||typeof hook.url!=='string')return false;
    try{const url=new URL(hook.url);return url.protocol==='http:'&&['127.0.0.1','localhost'].includes(url.hostname)&&!url.username&&!url.password&&url.pathname==='/api/hooks'&&(!url.searchParams.has('instance')||url.searchParams.get('instance')===this.owner.instance.id);}catch{return false;}
  }
  status(sessionId?:string,projectId?:string):ObservationStatus {
    const rows=this.owner.store.database.prepare(`SELECT session_id AS sessionId,agent_id AS agentId,agent_type AS type,project_id AS projectId,source,started_at AS startedAt,stopped_at AS stoppedAt,received_at AS receivedAt,status,parent_transcript AS parentTranscript,agent_transcript AS agentTranscript FROM observed_agents WHERE instance_id=? ${sessionId?'AND session_id=?':''} ${projectId?'AND project_id=?':''} ORDER BY received_at DESC LIMIT 500`).all(this.owner.instance.id,...(sessionId?[sessionId]:[]),...(projectId?[projectId]:[])) as ObservedAgentNode[];
    return {enabled:this.enabled,tokenConfigured:Boolean(this.token()),environmentVariable:'ACC_OBSERVATION_TOKEN',nodes:rows,limitation:'Observed events only. Repeated teammate starts update the same node; missing hooks do not prove absence. Activity is not a liveness guarantee.'};
  }
  handle(input:z.infer<typeof observationInput>) {
    if(input.intent==='disable'){this.setEnabled(false);return {enabled:false};}
    if(input.intent==='confirm')return this.owner.changes.confirm(input.token,input.confirmed);
    if(!this.token()&&!input.remove)throw new AppError('observation_token_not_configured',503);
    const capabilities=this.owner.configuration.scan(input.projectId).capabilities;
    if(!capabilities.supportsHttpHooks&&!input.remove)throw new AppError('http_hooks_unsupported',503);
    const url=`http://127.0.0.1:${process.env.ACC_PORT||'3000'}/api/hooks?instance=${this.owner.instance.id}`;
    const generated={type:'http',url,timeout:2,headers:{'x-acc-hook-token':'$ACC_OBSERVATION_TOKEN'},allowedEnvVars:['ACC_OBSERVATION_TOKEN'],...(capabilities.supportsHookOnFailure?{onFailure:'continue'}:{})};
    return this.owner.changes.proposeLocalSettings(input.projectId,input.remove?'remove observation hooks':'enable observation',settings=>{
      if(settings.hooks!==undefined&&(!settings.hooks||Array.isArray(settings.hooks)||typeof settings.hooks!=='object'))throw new AppError('invalid_settings');
      const hooks={...(settings.hooks||{}) as Record<string,unknown>};
      for(const event of ['SubagentStart','SubagentStop']) {
        const current=hooks[event];if(current!==undefined&&!Array.isArray(current))throw new AppError('invalid_settings');
        const groups=((current||[]) as unknown[]).map(group=>{
          if(!group||typeof group!=='object'||!Array.isArray((group as {hooks?:unknown}).hooks))throw new AppError('invalid_settings');
          const entry=group as {hooks:Record<string,unknown>[]};
          return {...entry,hooks:entry.hooks.filter(hook=>{if(!hook||Array.isArray(hook)||typeof hook!=='object')throw new AppError('invalid_settings');return !this.ownedHook(hook);})};
        }).filter(group=>group.hooks.length>0);
        hooks[event]=input.remove?groups:[...groups,{matcher:'',hooks:[generated]}];
      }
      settings.hooks=hooks;
    },()=>{if(!input.remove)this.setEnabled(true);});
  }
  async receive(request:Request) {
    if(!allowedHost(request.headers.get('host')))throw new AppError('host_denied',403);
    const instances=new URL(request.url).searchParams.getAll('instance');
    if(instances.length!==1||instances[0]!==this.owner.instance.id)throw new AppError('hook_instance_denied',403);
    const expected=this.token(),supplied=request.headers.get('x-acc-hook-token')||'';
    if(!expected||!/^[a-f0-9]{64}$/.test(supplied)||!timingSafeEqual(Buffer.from(expected),Buffer.from(supplied)))throw new AppError('hook_auth_denied',401);
    if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')throw new AppError('json_required',415);
    if(!this.enabled)return;
    const now=Date.now();if(now-this.budget.start>=10000)this.budget={start:now,count:0};
    if(++this.budget.count>200)return; // Drop excess observation; never hold up agent work.
    const event=await readJson(request,payload,{limit:64*1024,timeoutMs:1000});
    let projectId:string|null=null;
    if(event.cwd)try{const canonical=canonicalDirectory(validateAbsolutePath(event.cwd));projectId=this.owner.store.listProjects(this.owner.instance.id).filter(project=>isWithin(project.canonicalPath,canonical)).toSorted((a,b)=>b.canonicalPath.length-a.canonicalPath.length)[0]?.id||null;}catch{}
    const parent=event.transcript_path?transcriptReference(this.owner.filesystem,this.owner.instance.canonicalPath,event.transcript_path,event.session_id):null;
    const agent=event.agent_transcript_path?transcriptReference(this.owner.filesystem,this.owner.instance.canonicalPath,event.agent_transcript_path,event.session_id,event.agent_id):null;
    const timestamp=new Date().toISOString(),started=event.hook_event_name==='SubagentStart';
    this.owner.store.database.prepare(`INSERT INTO observed_agents VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(instance_id,session_id,agent_id) DO UPDATE SET agent_type=excluded.agent_type,project_id=COALESCE(excluded.project_id,observed_agents.project_id),source=excluded.source,started_at=COALESCE(observed_agents.started_at,excluded.started_at),stopped_at=excluded.stopped_at,received_at=excluded.received_at,status=excluded.status,parent_transcript=COALESCE(excluded.parent_transcript,observed_agents.parent_transcript),agent_transcript=COALESCE(excluded.agent_transcript,observed_agents.agent_transcript)`).run(this.owner.instance.id,event.session_id,event.agent_id,event.agent_type,projectId,event.hook_event_name,started?timestamp:null,started?null:timestamp,timestamp,started?'observed-active':'observed-stopped',parent,agent);
  }
}
