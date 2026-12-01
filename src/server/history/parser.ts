import { redactText,redactValue } from '../security/redaction';
import type { TranscriptEvent } from '@/types/history';
import { fingerprint } from '../configuration/documents';

const object=(value:unknown):Record<string,unknown>|null=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const date=(value:unknown)=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT/.test(value)&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
export function parseTranscript(text:string,baseOffset=0) {
  const events:TranscriptEvent[]=[],cwdCandidates:string[]=[];let malformed=0,unknown=0,position=baseOffset;
  for(const line of text.split(/\r?\n/)) {
    const current=position;position+=Buffer.byteLength(line)+1;if(!line.trim())continue;
    let value:Record<string,unknown>|null;try{value=object(JSON.parse(line));}catch{malformed++;continue;}
    if(!value){malformed++;continue;}
    if(typeof value.cwd==='string'&&value.cwd.length<=4096&&cwdCandidates.length<8)cwdCandidates.push(value.cwd);
    const type=value.type,message=object(value.message),timestamp=date(value.timestamp);
    const id=fingerprint(`${current}\0${line}`).slice(0,24);
    const kind=type==='user'?'user':type==='assistant'?'assistant':type==='system'?'system':'unknown';
    if(kind==='unknown'){unknown++;events.push({id,kind,timestamp,label:'Unsupported event',text:'This event format is not interpreted.'});continue;}
    let content:unknown=message?.content;
    if(content===undefined&&kind==='system')content=typeof value.content==='string'?value.content:undefined;
    if(typeof content==='string')events.push({id,kind,timestamp,label:kind,text:redactText(content).slice(0,128*1024)});
    else if(Array.isArray(content)) {
      for(const [index,part] of content.slice(0,256).entries()) {
        const block=object(part);if(!block)continue;
        if(block.type==='text'&&typeof block.text==='string')events.push({id:`${id}-${index}`,kind,timestamp,label:kind,text:redactText(block.text).slice(0,128*1024)});
        else if(block.type==='tool_use')events.push({id:`${id}-${index}`,kind:'tool',timestamp,label:typeof block.name==='string'?redactText(block.name).slice(0,128):'Tool call',text:JSON.stringify(redactValue(block.input),null,2)?.slice(0,64*1024)||'(no input)'});
        else if(block.type==='tool_result') {
          const result=typeof block.content==='string'?block.content:Array.isArray(block.content)?block.content.filter(item=>object(item)?.type==='text').map(item=>String(object(item)?.text||'')).join('\n'):'(structured result not displayed)';
          events.push({id:`${id}-${index}`,kind:'tool',timestamp,label:'Tool result',text:redactText(result).slice(0,128*1024)});
        }
      }
    } else {unknown++;events.push({id,kind:'unknown',timestamp,label:'Unsupported message',text:'Message content is not interpreted.'});}
    if(events.length>=1000)break;
  }
  return {events:events.slice(0,1000),cwdCandidates,malformed,unknown};
}
