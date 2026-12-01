'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Activity, ArrowUpRight, Bot, Command as CommandIcon, FolderKanban, History, Layers3, Menu, Search, Settings2, ShieldCheck, Terminal, Zap } from 'lucide-react';
import { Command } from 'cmdk';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

const navigation = [
  { group: 'CONTROL PLANE', items: [{ href: '/', label: 'Mission Control', icon: Activity }, { href: '/managed', label: 'Managed', icon: Bot }, { href: '/sessions', label: 'Sessions', icon: Terminal }] },
  { group: 'CONFIGURATION', items: [{ href: '/projects', label: 'Projects', icon: FolderKanban }, { href: '/agents', label: 'Agents', icon: Bot }, { href: '/skills', label: 'Skills', icon: Layers3 }] },
  { group: 'OBSERVABILITY', items: [{ href: '/history', label: 'History', icon: History }] },
  { group: 'SYSTEM', items: [{ href: '/settings', label: 'Settings', icon: Settings2 }] },
];
export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [palette, setPalette] = useState(false);
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setPalette(value => !value); }
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
  const links = <>
    <Link href="/" onClick={() => setMobile(false)} className="flex items-center gap-3 px-2 py-2 font-semibold tracking-tight"><span className="flex size-9 items-center justify-center rounded-xl border border-primary/30 bg-primary/10 text-primary"><Terminal size={19} /></span><span>Agent Control<span className="block text-xs font-normal tracking-wide text-muted-foreground">CENTER</span></span></Link>
    <div className="mt-8 flex items-center justify-between rounded-lg border border-border bg-background px-3 py-3 text-sm"><span className="flex items-center gap-2"><span className="size-2 rounded-full bg-primary" />Global</span><span className="text-[10px] text-muted-foreground">LIBRARY</span></div>
    <nav aria-label="Main navigation" className="mt-7 space-y-6">{navigation.map(section => <div key={section.group}><p className="mb-2 px-3 text-[10px] font-semibold tracking-[0.17em] text-muted-foreground">{section.group}</p><div className="space-y-1">{section.items.map(item => { const active = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href); return <Link key={item.href} href={item.href} onClick={() => setMobile(false)} aria-current={active ? 'page' : undefined} className={cn('flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors', active ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}><item.icon size={17} />{item.label}{active && <span className="ml-auto size-1.5 rounded-full bg-primary" />}</Link>; })}</div></div>)}</nav>
    <div className="mt-auto pt-8"><div className="rounded-xl border border-border bg-background p-3"><div className="flex items-center gap-2 text-xs font-medium"><ShieldCheck size={15} className="text-primary" />Local by design</div><p className="mt-2 text-xs leading-relaxed text-muted-foreground">Local storage. Managed task context goes to the selected runtime provider.</p></div><div className="mt-4 flex items-center justify-between px-2 font-mono text-[10px] text-muted-foreground"><span>V2 · In development</span><span>127.0.0.1</span></div></div>
  </>;
  return <div className="min-h-screen"><a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded focus:bg-primary focus:p-3 focus:text-primary-foreground">Skip to content</a><aside className="fixed inset-y-0 left-0 z-20 hidden w-60 flex-col border-r border-border bg-sidebar p-5 md:flex">{links}</aside><div className="md:ml-60"><header className="flex h-[76px] items-center justify-between gap-3 border-b border-border px-5 md:px-10"><div className="flex items-center gap-3"><Button variant="ghost" size="icon" className="md:hidden" aria-label="Open navigation" onClick={() => setMobile(true)}><Menu size={20} /></Button><span className="font-mono text-xs text-muted-foreground">WORKSPACE <span className="mx-2 text-border">/</span> <span className="text-foreground">{pathname.startsWith("/projects/") ? "Project" : "Global"}</span></span></div><div className="flex items-center gap-4"><Button variant="outline" size="sm" onClick={() => setPalette(true)} aria-label="Search or jump to page"><Search size={14} /><span className="hidden sm:inline">Search or jump to...</span><kbd className="ml-4 hidden text-[10px] text-muted-foreground sm:inline">⌘ K / Ctrl K</kbd></Button><span className="hidden items-center gap-2 text-xs text-muted-foreground lg:flex"><span className="size-1.5 rounded-full bg-primary" />Local workspace</span></div></header><main id="main-content" className="mx-auto max-w-[1560px] px-5 py-8 md:px-10 md:py-10">{children}</main></div>
    <Dialog open={mobile} onOpenChange={setMobile}><DialogContent className="inset-y-0 left-0 top-0 flex h-dvh max-h-none w-72 max-w-[90vw] translate-x-0 translate-y-0 flex-col rounded-none p-5"><DialogTitle><span className="sr-only">Navigation</span></DialogTitle><DialogDescription><span className="sr-only">Choose a workspace page</span></DialogDescription>{links}</DialogContent></Dialog>
    <Dialog open={palette} onOpenChange={setPalette}><DialogContent className="p-0"><DialogTitle><span className="sr-only">Command palette</span></DialogTitle><DialogDescription><span className="sr-only">Search workspace pages</span></DialogDescription><Command><div className="flex items-center gap-3 border-b border-border px-4 py-4"><CommandIcon size={18} className="text-primary" /><Command.Input aria-label="Find a page" placeholder="Where would you like to go?" className="w-full bg-transparent pr-8 text-sm outline-none" /></div><Command.List className="max-h-80 overflow-y-auto p-2"><Command.Empty className="px-3 py-8 text-center text-sm text-muted-foreground">No matching pages.</Command.Empty>{navigation.flatMap(section => section.items).map(item => <Command.Item key={item.href} value={item.label} onSelect={() => { router.push(item.href); setPalette(false); }} className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-3 text-sm text-muted-foreground data-[selected=true]:bg-accent data-[selected=true]:text-foreground"><item.icon size={17} />Go to {item.label}<ArrowUpRight className="ml-auto" size={14} /></Command.Item>)}</Command.List><div className="flex items-center gap-2 border-t border-border px-4 py-3 text-[11px] text-muted-foreground"><Zap size={12} />Navigate with ↑ ↓ · Enter to open · Esc to close</div></Command></DialogContent></Dialog>
  </div>;
}
