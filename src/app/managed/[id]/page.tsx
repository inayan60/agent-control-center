import { PageHeader } from '@/components/workspace';
import { ManagedSessions } from '@/components/managed-sessions';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <><PageHeader eyebrow="CONTROL PLANE / MANAGED CODEX" title="Managed session" description="Chat, activity, approvals and recovery for this owned thread." /><ManagedSessions sessionId={id} /></>; }
