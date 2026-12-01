import { z } from 'zod';
import type { ClaudeSession } from '@/types/live';
import { AppError } from '../errors';
import { fingerprint } from '../configuration/documents';
import { redactText } from '../security/redaction';

// Conservative safety subset, not a claim that all Claude ID formats match it.
export const safeSessionId=(id:string)=>/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id);
const row=z.object({cwd:z.string().min(1).max(4096),kind:z.enum(['interactive','background']),startedAt:z.number().finite().nonnegative(),id:z.string().max(256).optional(),sessionId:z.string().max(256).optional(),name:z.string().max(2048).optional(),pid:z.number().int().positive().optional(),state:z.string().max(64).optional(),status:z.string().max(64).optional(),waitingFor:z.string().max(4096).nullable().optional()});
export function parseSessions(raw:string):ClaudeSession[] {
  let input:unknown;try{input=JSON.parse(raw);}catch{throw new AppError('session_schema_unverified',502);}
  const parsed=z.array(row).max(2048).safeParse(input);if(!parsed.success)throw new AppError('session_schema_unverified',502);
  return [...new Map(parsed.data.map(item=>{
    const knownState=['working','blocked','done','failed','stopped'].includes(item.state||''),knownStatus=['busy','waiting','idle'].includes(item.status||'');
    const displayState:ClaudeSession['displayState']=item.state==='blocked'||item.status==='waiting'?'Needs input':item.state==='done'?'Completed':item.state==='failed'?'Failed':item.state==='stopped'?'Stopped':item.status==='idle'?'Idle':item.state==='working'||item.status==='busy'?'Working':'Unknown';
    const key=fingerprint(`${item.kind}\0${item.id||item.sessionId||item.pid}\0${item.cwd}\0${item.startedAt}`).slice(0,32);
    const session:ClaudeSession={key,id:item.id,sessionId:item.sessionId,name:item.name?redactText(item.name):undefined,cwd:redactText(item.cwd),kind:item.kind,startedAt:item.startedAt,pid:item.pid,state:item.state,status:item.status,waitingFor:item.waitingFor?redactText(item.waitingFor):undefined,displayState,actionable:item.kind==='background'&&Boolean(item.id&&safeSessionId(item.id))&&(knownState||knownStatus)};
    return [key,session] as const;
  })).values()];
}
