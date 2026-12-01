'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { LiveSnapshot } from '@/types/live';
import { SessionBrowser } from './session-browser';
import { useWorkspace } from './workspace';

export function LiveSessions({ projectId, primary = false }: { projectId?: string; primary?: boolean }) {
  const { data } = useWorkspace();
  const [snapshot, setSnapshot] = useState<LiveSnapshot | null>(null), [disconnected, setDisconnected] = useState(false), [clock, setClock] = useState(0);
  const [observationEnabled, setObservationEnabled] = useState<boolean | null>(null);
  useEffect(() => { let active = true; fetch('/api/observation').then(response => response.ok ? response.json() : null).then(value => { if (active && value) setObservationEnabled(value.enabled === true); }).catch(() => {}); return () => { active = false; }; }, []);
  useEffect(() => {
    const stream = new EventSource('/api/events');
    const listener = (event: MessageEvent) => { try { setSnapshot(JSON.parse(event.data)); setDisconnected(false); } catch { setDisconnected(true); } };
    stream.addEventListener('snapshot', listener); stream.onerror = () => setDisconnected(true);
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => { stream.close(); clearInterval(timer); };
  }, []);
  const stale = disconnected || Boolean(snapshot?.stale) || (Boolean(snapshot?.lastSuccess) && clock - Date.parse(snapshot!.lastSuccess!) > 10000);
  return <section aria-label="External Sessions" className={primary ? 'space-y-5' : 'mt-8 space-y-5'}>
    <div><h2 className="text-xl font-semibold">External Sessions</h2><p className="mt-2 text-xs text-muted-foreground">EXTERNAL · Limited control · Observation only. Respond in the existing Claude terminal.</p><p className="mt-2 flex flex-wrap gap-4 text-xs text-muted-foreground"><span>{stale ? 'Snapshot stale' : snapshot?.lastSuccess ? 'Live snapshot connected' : 'Connecting'}</span><span>Claude {snapshot?.version || 'version unavailable'}</span><span>Last refresh {snapshot?.lastSuccess ? new Date(snapshot.lastSuccess).toLocaleTimeString() : 'not yet available'}</span></p></div>
    {snapshot?.daemon === 'unavailable' && <p className="text-xs text-muted-foreground">Supervisor status is unavailable. Session listing is reported independently.</p>}
    {stale && <p role="status" className="rounded-xl border border-amber-500/40 p-4 text-sm">Live data temporarily unavailable. Last successful refresh: {snapshot?.lastSuccess || 'none'}. The last snapshot is preserved.</p>}
    <SessionBrowser sessions={snapshot?.sessions || []} projects={data?.projects || []} windows={data?.platform.os === 'win32'} projectId={projectId} ready={Boolean(snapshot?.lastSuccess)} stale={stale} />
    {observationEnabled === false && <p className="text-xs text-muted-foreground">Subagent observation is off. <Link className="text-primary hover:underline" href="/settings">Configure observation in Settings</Link> to receive future agent events.</p>}
  </section>;
}
