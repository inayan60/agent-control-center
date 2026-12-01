import { ConfigurationView } from '@/components/configuration';
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ project?: string }> }) { const { id } = await params; const query = await searchParams; return <ConfigurationView kind="agent" definitionId={id} projectId={query.project} />; }
