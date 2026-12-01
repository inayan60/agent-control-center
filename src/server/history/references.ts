import path from 'node:path';
import { FilesystemPolicy,isWithin,validateAbsolutePath } from '../filesystem/policy';

export function transcriptReference(policy:FilesystemPolicy,configDirectory:string,input:string,sessionId?:string,agentId?:string) {
  try {
    const normalized=validateAbsolutePath(input),directory=path.join(configDirectory,'projects');
    if(!isWithin(directory,normalized))return null;
    const root=policy.registerRoot(directory,'transcript'),relative=path.relative(root.canonicalPath,normalized).replaceAll('\\','/');
    const segments=relative.split('/');
    if(sessionId) {
      if(agentId){if(segments.length!==4||segments[1]!==sessionId||segments[2]!=='subagents'||segments[3]!==`agent-${agentId}.jsonl`)return null;}
      else if(segments.length!==2||segments[1]!==`${sessionId}.jsonl`)return null;
    }
    policy.authorize(root,relative,'read');return relative;
  }catch{return null;}
}
