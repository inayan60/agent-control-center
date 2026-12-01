'use client';
import { Button } from '@/components/ui/button';
export default function ErrorPage({ reset }: { reset: () => void }) { return <div role="alert" className="rounded-xl border border-border bg-card p-8"><h1 className="text-xl font-semibold">Workspace temporarily unavailable</h1><p className="my-4 text-sm text-muted-foreground">Check local storage access and close any other application instance.</p><Button onClick={reset}>Try again</Button></div>; }
