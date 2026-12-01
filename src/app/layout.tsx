import type { Metadata } from 'next';
import { AppShell } from '@/components/app-shell';
import './globals.css';
export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Agent Control Center', description: 'Your local Claude Code workspace' };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en"><body><div role="status" className="border-b border-border p-2 text-center text-sm">Laboratory edition — read-only by default. Managed execution remains blocked; no autonomous production claim.</div><AppShell>{children}</AppShell></body></html>; }
