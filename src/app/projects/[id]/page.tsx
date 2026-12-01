import { Projects } from '@/components/workspace';
import { ConfigurationView } from '@/components/configuration';
import { LiveSessions } from '@/components/live-sessions';
import { HistoryView } from '@/components/history';
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <><Projects projectId={id} /><LiveSessions projectId={id} /><ConfigurationView projectId={id} /><HistoryView projectId={id} /></>; }
