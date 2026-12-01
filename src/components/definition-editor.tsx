'use client';
import { useState } from 'react';
import { parseDocument } from 'yaml';
import type { DefinitionKind, DefinitionView } from '@/types/configuration';
import type { ChangeProposal } from '@/server/configuration/changes';
import { useWorkspace } from './workspace';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';

type Action='create'|'edit'|'duplicate'|'copy'|'delete'|'deny'|'default';
export function DefinitionEditor({definition,kind,projectId,onSaved}:{definition?:DefinitionView;kind:DefinitionKind;projectId?:string;onSaved:()=>void|Promise<void>}) {
  const {data}=useWorkspace();
  const [action,setAction]=useState<Action|null>(null),[mode,setMode]=useState<'form'|'source'>('form');
  const [source,setSource]=useState(''),[name,setName]=useState(''),[description,setDescription]=useState(''),[slug,setSlug]=useState('');
  const [scope,setScope]=useState<'user'|'project'>(projectId?'project':'user');
  const [proposal,setProposal]=useState<ChangeProposal|null>(null),[error,setError]=useState(''),[pending,setPending]=useState(false);
  function begin(next:Action) {
    setAction(next);setProposal(null);setError('');setMode('form');
    const initialName=definition?.name||'new-definition';
    setSource(definition?.source||`---\nname: ${initialName}\ndescription: Describe when to use this ${kind}\n---\nWrite instructions here.\n`);
    setName(next==='duplicate'?`${initialName}-copy`:initialName);setDescription(definition?.description||`Describe when to use this ${kind}`);
    setSlug(next==='duplicate'?`${initialName}-copy`:initialName);setScope(projectId?'project':'user');
  }
  // Both views edit the same YAML document. Only requested form fields change in the server AST.
  function switchMode() {
    if(mode==='form') {const match=source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);if(match)try{const doc=parseDocument(match[1]);doc.set('name',name);doc.set('description',description);setSource(`---\n${doc.toString()}---\n${source.slice(match[0].length)}`);}catch{}setMode('source');}
    else {const match=source.match(/^---\r?\n([\s\S]*?)\r?\n---/);if(match)try{const fields=parseDocument(match[1]).toJS({maxAliasCount:30});setName(String(fields.name||''));setDescription(String(fields.description||''));}catch{}setMode('form');}
  }
  async function request(confirm=false) {
    if(!data||!action)return;setPending(true);setError('');
    try {
      const special=['delete','deny','default'].includes(action);
      const body=confirm?{token:proposal?.token,confirmed:true}:{action,kind,id:definition?.id,projectId,scope,slug,denied:definition?.status==='denied'?false:undefined,...(!special?(mode==='form'?{...(definition?{}:{source}),fields:undefined}:{source}):{}),...(mode==='form'&&!special?{fields:{name,description}}:{})};
      // Creation uses the supplied source; after toggling source->form send that common document.
      if(!confirm&&!special&&mode==='form'&&(!definition||source!==definition.source)) {
        const match=source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
        if(match){const doc=parseDocument(match[1]);doc.set('name',name);doc.set('description',description);Object.assign(body,{source:`---\n${doc.toString()}---\n${source.slice(match[0].length)}`,fields:undefined});}
      }
      const response=await fetch('/api/changes',{method:confirm?'PUT':'POST',headers:{'Content-Type':'application/json','x-acc-csrf':data.csrfToken},body:JSON.stringify(body)});
      const result=await response.json();if(!response.ok)throw new Error(result.error==='proposal_stale'?'The file changed. Close this dialog and prepare a new diff.':`Change refused: ${result.error}.`);
      if(confirm){setAction(null);setProposal(null);await onSaved();}else setProposal(result);
    }catch(failure){setError(failure instanceof Error?failure.message:'The change could not be prepared.');}finally{setPending(false);}
  }
  return <><div className="flex flex-wrap gap-2">{!definition?<Button size="sm" onClick={()=>begin('create')}>Create {kind}</Button>:<>
    {definition.editable&&<><Button size="sm" variant="outline" onClick={()=>begin('edit')}>Edit</Button><Button size="sm" variant="outline" onClick={()=>begin('duplicate')}>Duplicate</Button><Button size="sm" variant="ghost" onClick={()=>begin('delete')}>Delete</Button></>}
    {projectId&&definition.kind==='agent'&&<>{definition.scope==='user'&&definition.editable&&<Button size="sm" variant="outline" onClick={()=>begin('copy')}>Copy to project</Button>}<Button size="sm" variant="outline" onClick={()=>begin('deny')}>{definition.status==='denied'?'Remove local deny':'Deny in project'}</Button><Button size="sm" variant="outline" disabled={definition.status!=='effective'} onClick={()=>begin('default')}>Set default</Button></>}
    {!definition.editable&&<span className="text-xs text-muted-foreground">Read-only source</span>}</>}
  </div><Dialog open={action!==null} onOpenChange={open=>{if(!open&&!pending)setAction(null);}}><DialogContent className="max-h-[90dvh] max-w-4xl overflow-y-auto"><DialogTitle>{proposal?'Review diff and confirm':`${action} ${kind}`}</DialogTitle><DialogDescription>{proposal?'Only this reviewed change will be applied. A private before-image is saved before replacement.':'Prepare a change. Nothing is written before the separate confirmation.'}</DialogDescription>
    {proposal?<div className="mt-5 space-y-4"><p className="break-all font-mono text-xs">{proposal.target}</p><div className="grid gap-3 md:grid-cols-2">{[['Before',proposal.before],['After',proposal.after]].map(([label,text])=><div key={label}><h3 className="mb-2 text-sm">{label}</h3><pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border p-3 font-mono text-xs">{text||'(absent)'}</pre></div>)}</div>{proposal.issues.map((issue,index)=><p key={index} className="text-xs text-amber-300">{issue.classification}: {issue.message}</p>)}<Button disabled={pending} onClick={()=>void request(true)}>Confirm {action}</Button></div>:<div className="mt-5 space-y-4">{['create','duplicate','copy'].includes(action||'')&&<><label className="block text-xs">File slug<Input aria-label="File slug" value={slug} onChange={event=>setSlug(event.target.value)} /></label>{action!=='copy'&&<label className="block text-xs">Destination scope<select aria-label="Destination scope" className="mt-2 block h-10 rounded border border-border bg-card px-3" value={scope} onChange={event=>setScope(event.target.value as 'user'|'project')}><option value="user">User library</option>{projectId&&<option value="project">Project</option>}</select></label>}</>}
    {!['delete','deny','default'].includes(action||'')&&<><Button variant="outline" size="sm" onClick={switchMode}>{mode==='form'?'Switch to source':'Switch to form'}</Button>{mode==='form'?<><label className="block text-xs">Name<Input aria-label="Definition name" value={name} onChange={event=>setName(event.target.value)} /></label><label className="block text-xs">Description<Input aria-label="Definition description" value={description} onChange={event=>setDescription(event.target.value)} /></label><p className="text-xs text-muted-foreground">Source view edits tools, model, permissions, skills and instructions. Existing unknown fields and comments are preserved by form changes.</p></>:<textarea aria-label="Definition source" value={source} onChange={event=>setSource(event.target.value)} className="min-h-72 w-full rounded-lg border border-border bg-background p-3 font-mono text-xs" />}</>}
    <Button disabled={pending||!data} onClick={()=>void request()}>Prepare diff</Button></div>}{error&&<p role="alert" className="mt-4 text-sm text-red-300">{error}</p>}
  </DialogContent></Dialog></>;
}
