import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../errors';
import type { AgentControlRuntime } from '../runtime/runtime';
import { fingerprint } from '../configuration/documents';
import { canonicalDirectory } from '../filesystem/policy';
import { TerminalLauncher } from './terminal';
import { redactText } from '../security/redaction';

export const liveInput=z.discriminatedUnion('intent',[
  z.object({intent:z.literal('prepare'),action:z.enum(['stop','respawn','rm']),key:z.string().max(64)}).strict(),
  z.object({intent:z.literal('dispatch'),projectId:z.string().uuid(),prompt:z.string().min(1).max(12000),agentId:z.string().max(64).optional()}).strict(),
  z.object({intent:z.literal('confirm'),token:z.string().uuid(),confirmed:z.literal(true)}).strict(),
  z.object({intent:z.literal('logs'),key:z.string().max(64)}).strict(),
  z.object({intent:z.literal('terminal'),key:z.string().max(64).optional(),projectId:z.string().uuid().optional()}).strict(),
]);
export interface LiveProposal {token:string;action:string;details:Record<string,unknown>;expiresAt:string}
type Pending={view:LiveProposal;input:z.infer<typeof liveInput>;identity?:string};
export class SessionControl {
  private proposals=new Map<string,Pending>();
  private busy=new Set<string>();
  constructor(readonly owner:AgentControlRuntime){}
  dispose(){this.proposals.clear();}
  private session(key:string) {
    const snapshot=this.owner.poller.snapshot;
    if(snapshot.stale||!snapshot.lastSuccess||Date.now()-Date.parse(snapshot.lastSuccess)>15000)throw new AppError('live_snapshot_stale',409);
    const session=snapshot.sessions.find(item=>item.key===key);
    if(!session?.actionable||!session.id)throw new AppError('session_action_unavailable',409);return session;
  }
  private dispatch(input:Extract<z.infer<typeof liveInput>,{intent:'dispatch'}>) {
    const project=this.owner.store.listProjects(this.owner.instance.id).find(item=>item.id===input.projectId);
    if(!project)throw new AppError('project_missing',404);
    const cwd=canonicalDirectory(project.canonicalPath);
    if((process.platform==='win32'?cwd.toLowerCase():cwd)!==project.canonicalPath)throw new AppError('project_changed',409);
    const snapshot=this.owner.configuration.scan(project.id,true);
    if(!snapshot.capabilities.supportsAgentView)throw new AppError('dispatch_capability_unverified',503);
    const selected=input.agentId?snapshot.agents.find(item=>item.id===input.agentId):snapshot.defaultAgent.name?snapshot.agents.find(item=>item.name===snapshot.defaultAgent.name&&item.status==='effective'):undefined;
    if(input.agentId&&!selected)throw new AppError('agent_missing',404);
    if(selected&&(selected.status!=='effective'||selected.fields.permissionMode==='bypassPermissions'))throw new AppError('dispatch_agent_unavailable');
    if(!selected&&snapshot.defaultAgent.name)throw new AppError('default_agent_unavailable');
    if(input.prompt.trimStart().startsWith('-'))throw new AppError('leading_hyphen_transport_unverified');
    if(!this.owner.claude.launcher?.native)throw new AppError('dispatch_native_launcher_required',503);
    return {cwd,prompt:input.prompt,agent:selected?.name,agentFingerprint:selected?.fingerprint};
  }
  async handle(input:z.infer<typeof liveInput>):Promise<unknown> {
    for(const [token,entry] of this.proposals)if(Date.parse(entry.view.expiresAt)<Date.now())this.proposals.delete(token);
    if(input.intent==='logs')return {text:await this.owner.claude.logs(this.session(input.key).id!)};
    if(input.intent==='terminal') {
      let cwd:string|undefined,id:string|undefined;
      if(input.key){const session=this.session(input.key);cwd=session.cwd;id=session.id;}
      else cwd=this.owner.store.listProjects(this.owner.instance.id).find(item=>item.id===input.projectId)?.canonicalPath;
      if(!cwd)throw new AppError('project_missing',404);
      return new TerminalLauncher(this.owner.claude.launcher).command(cwd,id);
    }
    if(input.intent==='confirm') {
      const proposal=this.proposals.get(input.token);this.proposals.delete(input.token);
      if(!proposal||Date.parse(proposal.view.expiresAt)<Date.now())throw new AppError('proposal_expired',409);
      if(proposal.input.intent==='dispatch') {
        const dispatch=this.dispatch(proposal.input);if(fingerprint(JSON.stringify([dispatch.cwd,dispatch.agent,dispatch.agentFingerprint]))!==proposal.identity)throw new AppError('dispatch_configuration_changed',409);return this.owner.claude.dispatch(dispatch);
      }
      if(proposal.input.intent!=='prepare')throw new AppError('invalid_request');
      const session=this.session(proposal.input.key);
      if(this.identity(session)!==proposal.identity)throw new AppError('session_changed',409);
      if(this.busy.has(session.key))throw new AppError('session_action_in_progress',409);
      this.busy.add(session.key);
      try {await this.owner.claude.action(proposal.input.action,session.id!);void this.owner.poller.refresh();return {accepted:true};}
      finally{this.busy.delete(session.key);}
    }
    if(this.proposals.size>=64)throw new AppError('too_many_proposals',429);
    let action:string,details:Record<string,unknown>,identity:string|undefined;
    if(input.intent==='dispatch') {
      const dispatch=this.dispatch(input);action='dispatch';identity=fingerprint(JSON.stringify([dispatch.cwd,dispatch.agent,dispatch.agentFingerprint]));details={project:dispatch.cwd,prompt:redactText(dispatch.prompt),agent:dispatch.agent||'Claude default',permissionMode:'default'};
    }else {
      const session=this.session(input.key);action=input.action;identity=this.identity(session);
      if(action==='respawn'&&!this.owner.configuration.scan().capabilities.supportsRespawn)throw new AppError('respawn_unsupported');
      details={id:session.id,name:session.name||'(unnamed)',project:session.cwd,cwd:session.cwd,state:session.state,status:session.status,worktree:session.worktree||'Not exposed by the supported session interface',warning:action==='rm'?'Claude may refuse removal to protect worktree changes. No force/discard is used.':undefined};
    }
    const token=randomUUID(),view={token,action,details,expiresAt:new Date(Date.now()+5*60000).toISOString()};this.proposals.set(token,{view,input,identity});return view;
  }
  private identity(session:{id?:string;sessionId?:string;startedAt:number;cwd:string;state?:string;status?:string}) {return fingerprint(JSON.stringify([session.id,session.sessionId,session.startedAt,session.cwd,session.state,session.status]));}
}
