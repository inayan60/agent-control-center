import type { LiveSnapshot } from '@/types/live';
import type { ClaudeClient } from '../claude/client';

export class ClaudeSessionPoller {
  snapshot:LiveSnapshot={sessions:[],lastSuccess:null,stale:false,error:null,daemon:'unknown',version:null,pollIntervalMs:2500};
  private listeners=new Set<(snapshot:LiveSnapshot)=>void>();
  private timer?:ReturnType<typeof setTimeout>;
  private controller?:AbortController;
  private inFlight?:Promise<void>;
  private disposed=false;
  private failures=0;
  constructor(readonly client:()=>ClaudeClient,readonly prepare:()=>Promise<string|null>,readonly interval=2500){}
  subscribe(listener:(snapshot:LiveSnapshot)=>void) {
    if(this.disposed)throw new Error('poller_disposed');
    this.listeners.add(listener);listener(this.snapshot);
    if(this.listeners.size===1)void this.refresh();
    return ()=>{this.listeners.delete(listener);if(!this.listeners.size){clearTimeout(this.timer);this.timer=undefined;this.controller?.abort();}};
  }
  refresh() {
    if(this.disposed)return Promise.resolve();if(this.inFlight)return this.inFlight;
    clearTimeout(this.timer);this.timer=undefined;const controller=new AbortController();this.controller=controller;
    this.inFlight=(async()=>{
      await Promise.resolve();
      try {
        const version=await this.prepare();
        if(controller.signal.aborted)return;
        const [sessions,daemon]=await Promise.all([this.client().listSessions(controller.signal),this.client().getDaemonStatus(controller.signal)]);
        if(controller.signal.aborted)return;
        this.failures=0;this.snapshot={sessions,daemon,version,lastSuccess:new Date().toISOString(),stale:false,error:null,pollIntervalMs:this.interval};
      }catch{if(controller.signal.aborted)return;this.failures++;this.snapshot={...this.snapshot,stale:true,error:'Live data temporarily unavailable',pollIntervalMs:Math.min(60000,this.interval*2**Math.min(this.failures,5))};}
      finally {
        this.inFlight=undefined;
        if(!controller.signal.aborted)for(const listener of this.listeners)try{listener(this.snapshot);}catch{}
        if(this.listeners.size&&!this.disposed)this.timer=setTimeout(()=>void this.refresh(),controller.signal.aborted?0:this.snapshot.pollIntervalMs);
      }
    })();return this.inFlight;
  }
  dispose(){this.disposed=true;clearTimeout(this.timer);this.controller?.abort();this.listeners.clear();}
}
