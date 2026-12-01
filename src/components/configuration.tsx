'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { FileText, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import type { ConfigurationSnapshot, DefinitionKind, DefinitionView } from '@/types/configuration';
import { useWorkspace, PageHeader } from './workspace';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import { DefinitionEditor } from './definition-editor';

export function useConfiguration(projectId?: string) {
  const [snapshot, setSnapshot] = useState<ConfigurationSnapshot | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async (force=false) => {
    const query=new URLSearchParams();if(projectId)query.set('project',projectId);if(force)query.set('rescan','1');
    const response = await fetch(`/api/configuration?${query}`, { cache: 'no-store' });
    if (!response.ok) throw new Error('Configuration is unavailable. Check directory access and the active instance.');
    return response.json() as Promise<ConfigurationSnapshot>;
  }, [projectId]);
  const refresh = useCallback(async () => { try { setSnapshot(await load(true)); setError(''); } catch { setError('Configuration is unavailable. Check directory access and the active instance.'); } }, [load]);
  useEffect(() => { let active = true; load().then(value => { if (active) { setSnapshot(value); setError(''); } }).catch(() => { if (active) setError('Configuration is unavailable. Check directory access and the active instance.'); }); return () => { active = false; }; }, [load]);
  return { snapshot, error, refresh };
}
export function DefinitionDetails({ definition }: { definition: DefinitionView }) {
  return <div className="space-y-4"><p className="text-sm text-muted-foreground">{definition.description}</p><dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-xs"><dt>Scope</dt><dd>{definition.scope}</dd><dt>Status</dt><dd>{definition.status}</dd><dt>Source</dt><dd className="break-all font-mono">{definition.sourcePath}</dd></dl>{definition.issues.length > 0 && <ul className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs">{definition.issues.map((issue,index) => <li key={index}><strong>{issue.classification}</strong>{issue.field ? ` · ${issue.field}` : ''}: {issue.message}</li>)}</ul>}<h3 className="text-sm font-medium">Source</h3><pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border bg-background p-4 font-mono text-xs">{definition.source}</pre></div>;
}
export function ConfigurationView({ projectId: fixedProjectId, kind, definitionId }: { projectId?: string; kind?: DefinitionKind; definitionId?: string }) {
  const { data } = useWorkspace();
  const [selectedProject, setSelectedProject] = useState('');
  const projectId = fixedProjectId || selectedProject || undefined;
  const { snapshot, error, refresh } = useConfiguration(projectId);
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState('all');
  const [inspected, setInspected] = useState<DefinitionView | null>(null);
  const [comparison,setComparison]=useState<string[]>([]);
  const [assignments,setAssignments]=useState<{targetPath:string;status:string}[]>([]);
  useEffect(()=>{if(!projectId)return;let active=true;fetch(`/api/changes?project=${projectId}`).then(response=>response.ok?response.json():[]).then(value=>{if(active)setAssignments(value);}).catch(()=>{});return()=>{active=false;};},[projectId,snapshot?.refreshedAt]);
  const definitions = kind === 'agent' ? snapshot?.agents : kind === 'skill' ? snapshot?.skills : [...(snapshot?.agents || []), ...(snapshot?.skills || [])];
  const detail = definitionId ? definitions?.find(item => item.id === definitionId) : undefined;
  return <section className={fixedProjectId ? 'mt-8' : ''}>
    {!fixedProjectId && <PageHeader eyebrow="CONFIGURATION / SCOPE RESOLUTION" title={kind === 'skill' ? 'Skills' : 'Agents'} description="Inspect definitions, provenance and effective configuration across your selected scope." />}
    <div className="mb-5 flex flex-wrap gap-3">{!fixedProjectId && <select aria-label="Configuration project" value={selectedProject} onChange={event => setSelectedProject(event.target.value)} className="h-10 max-w-full rounded-lg border border-border bg-card px-3 text-sm"><option value="">Global library</option>{data?.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select>}<div className="relative min-w-40 flex-1"><Search size={15} className="absolute left-3 top-3 text-muted-foreground" /><Input aria-label="Search definitions" placeholder="Find an agent or skill..." value={search} onChange={event => setSearch(event.target.value)} className="h-10 pl-9" /></div><select aria-label="Filter scope" value={scope} onChange={event => setScope(event.target.value)} className="h-10 rounded-lg border border-border bg-card px-3 text-sm">{['all','managed','project','user','plugin'].map(item => <option key={item}>{item}</option>)}</select><Button variant="outline" onClick={() => void refresh()} aria-label="Rescan configuration"><RefreshCw size={15} />Rescan</Button></div>
    {error && <p role="alert" className="mb-4 text-sm text-red-300">{error}</p>}{!snapshot && !error && <p role="status" className="py-8 text-sm text-muted-foreground">Loading configuration...</p>}
    {detail ? <DefinitionDetails definition={detail} /> : <div className="grid gap-3 lg:grid-cols-2">{definitions?.filter(item => (scope === 'all' || item.scope === scope) && `${item.name} ${item.description}`.toLowerCase().includes(search.toLowerCase())).map(item => <article key={item.id} className="min-w-0 rounded-xl border border-border bg-card p-5"><div className="flex items-start gap-3"><FileText size={19} className="mt-1 shrink-0 text-primary" /><div className="min-w-0 flex-1"><h2 className="break-all font-medium"><button className="text-left hover:text-primary" onClick={() => setInspected(item)}>{item.name || 'Invalid definition'}</button></h2><p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{item.description}</p></div><span className="rounded border border-border px-2 py-1 text-[10px]">{item.status}</span></div><div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-muted-foreground"><span>{item.scope} · {item.kind}</span>{item.issues.length > 0 && <span className="flex items-center gap-1 text-amber-300"><ShieldAlert size={12} />{item.issues.length} notices</span>}<Button className="ml-auto" variant="outline" size="sm" onClick={() => setInspected(item)}>Inspect</Button><Link href={`/${item.kind === 'agent' ? 'agents' : 'skills'}/${item.id}${projectId ? `?project=${projectId}` : ''}`} className="text-primary hover:underline">Open</Link></div></article>)}</div>}
    {snapshot && !definitions?.length && <div className="rounded-xl border border-dashed border-border py-14 text-center text-sm text-muted-foreground">No definitions found in this scope.</div>}
    {snapshot&&<div className="mt-5 flex flex-wrap gap-3"><DefinitionEditor kind={kind||'agent'} projectId={projectId} onSaved={refresh} />{!kind&&<DefinitionEditor kind="skill" projectId={projectId} onSaved={refresh} />}{definitions?.map(item=><label className="flex items-center gap-2 text-xs" key={item.id}><input type="checkbox" aria-label={`Compare ${item.name}`} checked={comparison.includes(item.id)} onChange={event=>setComparison(current=>event.target.checked?[...current.slice(-1),item.id]:current.filter(id=>id!==item.id))} />{item.name}</label>)}</div>}
    {comparison.length===2&&<div className="mt-5 grid gap-3 lg:grid-cols-2">{comparison.map(id=>{const item=definitions?.find(item=>item.id===id);return item?<div key={id} className="min-w-0 rounded-xl border border-border p-4"><DefinitionDetails definition={item} /></div>:null;})}</div>}
    {assignments.length>0&&<div className="mt-5 rounded-xl border border-border p-4"><h2 className="text-sm font-medium">Copied agents · divergence</h2>{assignments.map(item=><p className="mt-2 break-all text-xs text-muted-foreground" key={item.targetPath}>{item.targetPath} · {item.status}</p>)}</div>}
    {detail&&<div className="mt-5"><DefinitionEditor definition={detail} kind={detail.kind} projectId={projectId} onSaved={refresh} /></div>}
    {snapshot && !kind && <div className="mt-7 space-y-5"><div className="rounded-xl border border-border bg-card p-5"><h2 className="font-medium">Default agent</h2><p className="mt-2 text-sm text-muted-foreground">{snapshot.defaultAgent.name || 'Not configured'} · {snapshot.defaultAgent.status}</p></div>{[{ title: 'Settings', values: snapshot.settings },{ title: 'MCP diagnostics', values: snapshot.mcp },{ title: 'Hooks · read-only', values: snapshot.hooks },{ title: 'CLAUDE.md · read-only', values: snapshot.instructions }].map(section => <details key={section.title} className="rounded-xl border border-border bg-card p-5"><summary className="cursor-pointer text-sm font-medium">{section.title} ({section.values.length})</summary><pre className="mt-4 max-h-96 overflow-auto whitespace-pre-wrap break-all text-xs text-muted-foreground">{JSON.stringify(section.values,null,2)}</pre></details>)}</div>}
    {snapshot && <div className="mt-5 space-y-2 text-xs text-muted-foreground"><p>{snapshot.capabilities.evidence}</p>{snapshot.warnings.map(warning => <p key={warning}>{warning}</p>)}</div>}
    <Dialog open={Boolean(inspected)} onOpenChange={value => { if (!value) setInspected(null); }}><DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto"><DialogTitle>{inspected?.name || 'Definition'}</DialogTitle><DialogDescription>Configuration inspection · untrusted source rendered as text</DialogDescription>{inspected && <div className="mt-5 space-y-5"><DefinitionDetails definition={inspected} /><DefinitionEditor definition={inspected} kind={inspected.kind} projectId={projectId} onSaved={async()=>{setInspected(null);await refresh();}} /></div>}</DialogContent></Dialog>
  </section>;
}
