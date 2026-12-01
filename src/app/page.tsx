import { Overview,PageHeader } from '@/components/workspace';
import { LiveSessions } from '@/components/live-sessions';
import { ManagedSessions } from '@/components/managed-sessions';
export default function Page() { return <><PageHeader eyebrow="AGENT CONTROL PLANE / V2" title="Mission Control" description="Prioritize attention, manage owned threads and observe external sessions with clear capability boundaries." /><ManagedSessions mission /><Overview /><div className="mt-10"><LiveSessions primary /></div></>; }
