import { PageHeader } from '@/components/workspace';
import { ManagedSessions } from '@/components/managed-sessions';
export default function Page() { return <><PageHeader eyebrow="CONTROL PLANE / MANAGED" title="Managed sessions" description="App-owned Codex threads, lifecycle and policy decisions." /><ManagedSessions /></>; }
