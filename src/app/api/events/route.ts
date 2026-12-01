import { getRuntime } from '@/server/runtime/runtime';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export function GET(request:Request) {
  const poller=getRuntime().poller,encoder=new TextEncoder();let cleanup=()=>{};
  const stream=new ReadableStream<Uint8Array>({start(controller){
    let closed=false;
    const send=(data:string)=>{if(!closed&&(controller.desiredSize??1)>0)try{controller.enqueue(encoder.encode(data));}catch{cleanup();}};
    const unsubscribe=poller.subscribe(snapshot=>send(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`));
    const heartbeat=setInterval(()=>send(': heartbeat\n\n'),10000);
    cleanup=()=>{if(closed)return;closed=true;clearInterval(heartbeat);unsubscribe();request.signal.removeEventListener('abort',cleanup);try{controller.close();}catch{}};
    request.signal.addEventListener('abort',cleanup,{once:true});if(request.signal.aborted)cleanup();
  },cancel(){cleanup();}});
  return new Response(stream,{headers:{'Content-Type':'text/event-stream','Cache-Control':'no-store, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'}});
}
