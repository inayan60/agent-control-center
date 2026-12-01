'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRight, ChevronRight, FolderKanban, HardDrive, LoaderCircle, Plus, ShieldCheck, Terminal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import type { ClaudeInstance, Project } from '@/server/db/store';
type Bootstrap = { csrfToken: string; instance: ClaudeInstance; projects: Project[]; platform: { os: string; architecture: string; node: string; wsl: boolean }; phase: number };
async function loadWorkspace(): Promise<Bootstrap> {
  const response = await fetch('/api/bootstrap', { cache: 'no-store' });
  if (!response.ok) throw new Error('Workspace unavailable');
  return response.json();
}
export function useWorkspace() {
  const [data, setData] = useState<Bootstrap | null>(null);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      setData(await loadWorkspace()); setError('');
    } catch { setError('Workspace storage is unavailable or already open in another process.'); }
  }, []);
  useEffect(() => {
    let active = true;
    loadWorkspace().then(result => { if (active) setData(result); }).catch(() => { if (active) setError('Workspace storage is unavailable or already open in another process.'); });
    return () => { active = false; };
  }, []);
  return { data, error, refresh };
}
export function PageHeader({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: ReactNode }) {
  return <div className="mb-8 flex flex-wrap items-end justify-between gap-4"><div><p className="mb-3 font-mono text-[10px] tracking-[0.16em] text-primary">{eyebrow}</p><h1 className="text-3xl font-semibold tracking-tight">{title}</h1><p className="mt-3 max-w-2xl text-sm leading-relaxed text-muted-foreground">{description}</p></div>{action}</div>;
}
function Status({ error, loading }: { error: string; loading: boolean }) {
  if (error) return <div role="alert" className="mb-5 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm">{error}</div>;
  if (loading) return <div role="status" className="mb-5 flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="animate-spin" size={16} />Loading local workspace...</div>;
  return null;
}
export function Overview() {
  const { data, error } = useWorkspace();
  return <section className="mt-10 rounded-xl border border-border bg-card p-5"><div className="mb-5 flex flex-wrap items-center justify-between gap-3"><h2 className="font-medium">Your projects</h2><Link href="/projects" className="flex items-center gap-2 text-xs text-primary hover:underline">Manage projects<ArrowRight size={13} /></Link></div><Status error={error} loading={!data&&!error} />{data?.projects.length?<div className="grid gap-3 lg:grid-cols-2">{data.projects.slice(0,6).map(project=><Link key={project.id} href={`/projects/${project.id}`} className="flex min-w-0 items-center gap-3 rounded-lg border border-border p-4 hover:bg-accent"><FolderKanban size={18} className="shrink-0 text-primary" /><div className="min-w-0"><p className="text-sm font-medium">{project.name}</p><p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">{project.canonicalPath}</p></div><ChevronRight size={15} className="ml-auto shrink-0 text-muted-foreground" /></Link>)}</div>:data&&<p className="text-sm text-muted-foreground">No projects registered. Add a folder to inspect configuration and dispatch tasks.</p>}<div className="mt-5 flex flex-wrap gap-4 border-t border-border pt-4 text-xs text-primary"><Link className="hover:underline" href="/agents">Agent library</Link><Link className="hover:underline" href="/skills">Skills</Link><Link className="hover:underline" href="/history">Session history</Link><Link className="hover:underline" href="/settings">Connection and observation settings</Link></div></section>;
}
const errorMessages: Record<string, string> = { project_already_registered: 'This folder is already registered in this instance.', directory_unavailable: 'The directory could not be opened. Check that it exists and is accessible.', absolute_path_required: 'Enter an absolute local directory path.', unsafe_windows_path: 'Enter a local drive path without network, device or alternate stream syntax.', path_traversal: 'Use the directory path without parent traversal.', project_missing: 'This project is no longer registered.' };
export function Projects({ projectId }: { projectId?: string }) {
  const { data, error, refresh } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Project | null>(null);
  const [removing, setRemoving] = useState<Project | null>(null);
  const [name, setName] = useState('');
  const [directory, setDirectory] = useState('');
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState(false);
  async function mutation(url: string, method: string, body: object) {
    if (!data) return;
    setPending(true); setFormError('');
    try {
      const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'x-acc-csrf': data.csrfToken }, body: JSON.stringify(body) });
      if (!response.ok) { const result = await response.json(); throw new Error(errorMessages[result.error] || 'The change could not be saved. Refresh and try again.'); }
      await refresh(); setOpen(false); setEditing(null); setRemoving(null);
    } catch (failure) { setFormError(failure instanceof Error ? failure.message : 'The change could not be saved.'); }
    finally { setPending(false); }
  }
  function begin(project?: Project) { setEditing(project || null); setName(project?.name || ''); setDirectory(project?.canonicalPath || ''); setFormError(''); setOpen(true); }
  function submit(event: FormEvent) { event.preventDefault(); void mutation(editing ? `/api/projects/${editing.id}` : '/api/projects', editing ? 'PATCH' : 'POST', editing ? { name } : { name, directory }); }
  const visible = projectId ? data?.projects.filter(project => project.id === projectId) : data?.projects;
  return <><PageHeader eyebrow="CONFIGURATION / LOCAL REGISTRY" title={projectId ? (visible?.[0]?.name || 'Project') : 'Projects'} description="Register local directories and organize your workspace. Registration does not grant unrestricted file access." action={<Button disabled={!data} onClick={() => begin()}><Plus size={16} />Add project</Button>} /><Status error={error} loading={!data && !error} />
    {visible?.length ? <div className="grid gap-4 xl:grid-cols-2">{visible.map(project => <article key={project.id} className="rounded-xl border border-border bg-card p-6"><div className="flex items-start gap-3"><div className="rounded-lg bg-primary/10 p-3 text-primary"><FolderKanban size={20} /></div><div className="min-w-0 flex-1"><h2 className="font-semibold"><Link className="hover:text-primary" href={`/projects/${project.id}`}>{project.name}</Link></h2><p className="mt-2 break-all font-mono text-xs leading-relaxed text-muted-foreground">{project.canonicalPath}</p></div></div><div className="mt-6 flex flex-wrap items-center gap-2 border-t border-border pt-4"><span className="mr-auto text-[11px] text-muted-foreground">Registered · Capability-scoped access</span><Button size="sm" variant="outline" onClick={() => begin(project)}>Rename</Button><Button size="sm" variant="ghost" onClick={() => { setRemoving(project); setFormError(''); }}>Remove</Button></div>{projectId && <p className="mt-4 text-sm text-muted-foreground">Inspect effective configuration and live sessions below.</p>}</article>)}</div> : data && <div className="rounded-xl border border-dashed border-border bg-card px-6 py-20 text-center"><FolderKanban className="mx-auto mb-5 text-primary" size={32} strokeWidth={1.5} /><h2 className="text-lg font-medium">{projectId ? 'Project not found' : 'No projects registered'}</h2><p className="mt-3 text-sm text-muted-foreground">{projectId ? 'It may have been removed or belong to another Claude instance.' : 'Add a local folder to begin organizing your workspace.'}</p></div>}
    <Dialog open={open} onOpenChange={value => { if (!pending) setOpen(value); }}><DialogContent><DialogTitle>{editing ? 'Rename project' : 'Add a project'}</DialogTitle><DialogDescription>{editing ? 'Change its display name in this dashboard.' : 'Choose an existing local directory. Its files will not be modified.'}</DialogDescription><form onSubmit={submit} className="mt-6 space-y-4"><div><label htmlFor="project-name" className="mb-2 block text-xs font-medium">Display name</label><Input id="project-name" value={name} onChange={event => setName(event.target.value)} required maxLength={80} placeholder="My project" /></div>{!editing && <div><label htmlFor="project-directory" className="mb-2 block text-xs font-medium">Absolute directory path</label><Input id="project-directory" value={directory} onChange={event => setDirectory(event.target.value)} required placeholder="C:\dev\my-project" className="font-mono text-xs" /></div>}{formError && <p role="alert" className="text-sm text-red-300">{formError}</p>}<Button type="submit" disabled={pending} className="mt-2 w-full">{pending && <LoaderCircle className="animate-spin" size={14} />}{editing ? 'Save name' : 'Register project'}</Button></form></DialogContent></Dialog>
    <Dialog open={Boolean(removing)} onOpenChange={value => { if (!value && !pending) setRemoving(null); }}><DialogContent><DialogTitle>Remove from dashboard?</DialogTitle><DialogDescription>{removing?.name} will leave this registry. The directory and all project files stay on disk.</DialogDescription>{formError && <p role="alert" className="mt-4 text-sm text-red-300">{formError}</p>}<div className="mt-6 flex justify-end gap-3"><Button variant="outline" disabled={pending} onClick={() => setRemoving(null)}>Keep project</Button><Button variant="destructive" disabled={pending} onClick={() => void mutation(`/api/projects/${removing?.id}`, 'DELETE', {})}>Remove project</Button></div></DialogContent></Dialog>
  </>;
}
export function Settings() {
  const { data, error } = useWorkspace();
  return <><PageHeader eyebrow="SYSTEM / LOCAL ENVIRONMENT" title="Settings" description="Your active Claude instance and the boundaries of this workspace." /><Status error={error} loading={!data && !error} />{data && <div className="space-y-5"><section className="rounded-xl border border-border bg-card p-6"><h2 className="flex items-center gap-3 text-sm font-semibold"><Terminal size={18} className="text-primary" />Active Claude instance</h2><p className="mt-4 break-all font-mono text-xs text-muted-foreground">{data.instance.canonicalPath}</p><p className="mt-3 text-xs text-muted-foreground">Detected from CLAUDE_CONFIG_DIR or the default location. Configuration discovery uses bounded, file-specific capabilities.</p></section><section className="rounded-xl border border-border bg-card p-6"><h2 className="flex items-center gap-3 text-sm font-semibold"><HardDrive size={18} className="text-primary" />Runtime environment</h2><dl className="mt-5 grid grid-cols-2 gap-y-4 text-sm"><dt className="text-muted-foreground">Platform</dt><dd className="font-mono text-xs">{data.platform.os} / {data.platform.architecture}{data.platform.wsl ? ' · WSL' : ''}</dd><dt className="text-muted-foreground">Node.js</dt><dd className="font-mono text-xs">{data.platform.node}</dd><dt className="text-muted-foreground">Network</dt><dd className="font-mono text-xs">127.0.0.1 · loopback</dd></dl></section><section className="rounded-xl border border-border p-6"><h2 className="flex items-center gap-3 text-sm font-semibold"><ShieldCheck size={18} className="text-primary" />Privacy defaults</h2><ul className="mt-5 space-y-3 text-sm text-muted-foreground"><li>Telemetry: off</li><li>Transcript content indexing: off by default; view current status in <Link href="/history" className="text-primary underline">History</Link></li><li>Observation hooks: opt-in (see receiver settings below)</li><li>Claude session actions: explicit confirmation required</li></ul></section></div>}</>;
}
