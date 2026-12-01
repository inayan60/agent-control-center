'use client';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useRef, type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export function DialogContent({ children, className, onOpenAutoFocus, onCloseAutoFocus, ...props }: ComponentProps<typeof DialogPrimitive.Content>) {
  const returnFocus=useRef<HTMLElement|null>(null);
  return <DialogPrimitive.Portal><DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/70 backdrop-blur-sm" /><DialogPrimitive.Content className={cn('fixed left-1/2 top-1/2 z-50 max-h-[90dvh] overflow-y-auto w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-card p-6 shadow-2xl focus:outline-none', className)} {...props} onOpenAutoFocus={event=>{returnFocus.current=document.activeElement instanceof HTMLElement?document.activeElement:null;onOpenAutoFocus?.(event);}} onCloseAutoFocus={event=>{onCloseAutoFocus?.(event);if(!event.defaultPrevented&&returnFocus.current?.isConnected){event.preventDefault();returnFocus.current.focus();}}}>{children}<DialogPrimitive.Close className="absolute right-4 top-4 rounded p-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"><X size={18} /><span className="sr-only">Close</span></DialogPrimitive.Close></DialogPrimitive.Content></DialogPrimitive.Portal>;
}
export function DialogTitle({ children }: { children: ReactNode }) { return <DialogPrimitive.Title className="pr-8 text-lg font-semibold">{children}</DialogPrimitive.Title>; }
export function DialogDescription({ children }: { children: ReactNode }) { return <DialogPrimitive.Description className="mt-2 text-sm leading-relaxed text-muted-foreground">{children}</DialogPrimitive.Description>; }
