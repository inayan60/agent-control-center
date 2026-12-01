import fs from 'node:fs';
import path from 'node:path';
import { watch,type FSWatcher } from 'chokidar';
import type { AgentControlRuntime } from '../runtime/runtime';
import { AppError } from '../errors';
import { canonicalDirectory,isWithin,type RootCapability } from '../filesystem/policy';
import { fingerprint } from '../configuration/documents';
import { redactText } from '../security/redaction';
import { parseTranscript } from './parser';
import type { HistoryEntry,HistorySnapshot,TranscriptPage } from '@/types/history';

export interface HistoryFilter {projectId?:string;query?:string;content?:boolean;after?:number;before?:number;offset?:number}
const columns='id,session_id AS sessionId,agent_id AS agentId,kind,project_id AS projectId,relative_path AS relativePath,mtime,size,fingerprint,indexed_at AS indexedAt,content_partial AS contentPartial';
const validId=(value:string)=>/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(value);
export class HistoryService {
  private pending?:Promise<void>;
  private watcher?:FSWatcher;
  private timer:ReturnType<typeof setInterval>;
  private dirty=true;
  private disposed=false;
  private warnings:string[]=[];
  private lastScan:string|null=null;
  constructor(readonly owner:AgentControlRuntime){this.timer=setInterval(()=>void this.refresh().catch(()=>{}),30000);this.timer.unref();}
  private setting(key:string){return (this.owner.store.database.prepare('SELECT value FROM app_settings WHERE key=?').get(`${key}:${this.owner.instance.id}`) as {value?:string}|undefined)?.value;}
  private set(key:string,value:string){this.owner.store.database.prepare('INSERT INTO app_settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(`${key}:${this.owner.instance.id}`,value);}
  get contentIndexing(){return this.setting('transcriptContentIndexing')==='true';}
  get metadataIndexing(){return this.setting('historyIndexPaused')!=='true';}
  get retentionDays(){const value=Number(this.setting('historyRetentionDays')||30);return Number.isInteger(value)&&value>=1&&value<=3650?value:30;}
  dispose(){this.disposed=true;clearInterval(this.timer);void this.watcher?.close();}
  refresh(force=false) {
    if(this.disposed||!this.metadataIndexing)return Promise.resolve();
    if(this.pending)return this.pending;
    if(!force&&!this.dirty&&this.lastScan&&Date.now()-Date.parse(this.lastScan)<30000)return Promise.resolve();
    this.pending=Promise.resolve().then(()=>this.scan()).finally(()=>{this.pending=undefined;});return this.pending;
  }
  private root(){return this.owner.filesystem.registerRoot(path.join(this.owner.instance.canonicalPath,'projects'),'transcript');}
  private entries(root:RootCapability,relative:string) {
    const directory=path.join(/* turbopackIgnore: true */ root.canonicalPath,relative);
    const info=fs.lstatSync(directory);if(info.isSymbolicLink()||!info.isDirectory()||!isWithin(root.canonicalPath,fs.realpathSync.native(directory)))throw new AppError('link_denied',403);
    return fs.readdirSync(directory,{withFileTypes:true}).filter(item=>!item.isSymbolicLink()&&!item.name.startsWith('.'));
  }
  private project(candidates:string[],relative:string):string|null {
    const projects=this.owner.store.listProjects(this.owner.instance.id);
    for(const candidate of candidates)try{const canonical=canonicalDirectory(candidate);const found=projects.filter(item=>isWithin(item.canonicalPath,canonical)).toSorted((a,b)=>b.canonicalPath.length-a.canonicalPath.length)[0];if(found)return found.id;}catch{}
    const observed=this.owner.store.database.prepare('SELECT project_id AS projectId FROM observed_agents WHERE instance_id=? AND (parent_transcript=? OR agent_transcript=?) AND project_id IS NOT NULL ORDER BY received_at DESC LIMIT 1').get(this.owner.instance.id,relative,relative) as {projectId:string}|undefined;
    return observed?.projectId||null;
  }
  private row(id:string):HistoryEntry {
    const row=this.owner.store.database.prepare(`SELECT ${columns} FROM history_index WHERE instance_id=? AND id=?`).get(this.owner.instance.id,id) as HistoryEntry|undefined;
    if(!row)throw new AppError('history_missing',404);return {...row,contentPartial:Boolean(row.contentPartial)};
  }
  private page(root:RootCapability,entry:HistoryEntry,offset:number,limit=256*1024) {
    const range=this.owner.filesystem.readRange(root,entry.relativePath,offset,limit);
    if(fingerprint(`${entry.relativePath}\0${range.fingerprint}`)!==entry.fingerprint)throw new AppError('transcript_changed',409);
    let start=0,consumed=range.buffer.length;const warnings:string[]=[];
    if(offset>0){const previous=this.owner.filesystem.readRange(root,entry.relativePath,offset-1,1);if(previous.fingerprint!==range.fingerprint)throw new AppError('transcript_changed',409);if(previous.buffer[0]!==10){const newline=range.buffer.indexOf(10);start=newline<0?range.buffer.length:newline+1;warnings.push('A large or partial record was skipped at the page boundary.');}}
    const eof=range.nextOffset===range.total;
    if(!eof){const newline=range.buffer.lastIndexOf(10);if(newline>=start)consumed=newline+1;else{start=range.buffer.length;warnings.push('A single record exceeds this bounded page; continue to skip it safely.');}}
    const parsed=parseTranscript(range.buffer.subarray(start,consumed).toString('utf8'),offset+start);
    if(parsed.malformed)warnings.push(`${parsed.malformed} malformed records were skipped.`);
    if(parsed.unknown)warnings.push(`${parsed.unknown} unsupported records were not interpreted.`);
    return {...parsed,warnings,nextOffset:eof?null:offset+consumed,readBytes:consumed};
  }
  private async scan() {
    this.dirty=false;this.warnings=[];let root:RootCapability;
    try{root=this.root();}catch{this.warnings=['The documented transcript directory is unavailable or missing.'];this.prune();this.lastScan=new Date().toISOString();return;}
    if(!this.watcher){this.watcher=watch(root.canonicalPath,{ignoreInitial:true,followSymlinks:false,depth:4});this.watcher.on('all',()=>{this.dirty=true;}).on('error',()=>{this.dirty=true;});}
    const candidates:{relative:string;sessionId:string;agentId:string|null}[]=[];let visited=0,incomplete=false;
    try{
      for(const folder of this.entries(root,'')) {
        if(!folder.isDirectory()||visited>10000)continue;
        try{for(const item of this.entries(root,folder.name)) {
          if(++visited>10000){incomplete=true;break;}
          if(item.isFile()&&item.name.endsWith('.jsonl')&&validId(item.name.slice(0,-6)))candidates.push({relative:`${folder.name}/${item.name}`,sessionId:item.name.slice(0,-6),agentId:null});
          else if(item.isDirectory()&&validId(item.name))try{for(const agent of this.entries(root,`${folder.name}/${item.name}/subagents`)) {
            if(++visited>10000){incomplete=true;break;}
            if(agent.isFile()&&/^agent-[A-Za-z0-9_-]+\.jsonl$/.test(agent.name))candidates.push({relative:`${folder.name}/${item.name}/subagents/${agent.name}`,sessionId:item.name,agentId:agent.name.slice(6,-6)});
          }}catch{/* Documented subagents folder is optional. */}
        }}catch{incomplete=true;}
      }
    }catch{incomplete=true;}
    const db=this.owner.store.database,seen=new Set<string>();let sampleBudget=8*1024*1024,contentBudget=20*1024*1024,skipped=0;
    const cutoff=Date.now()-this.retentionDays*86400000;
    for(const [index,candidate] of candidates.entries()) {
      if(this.disposed)return;
      try {
        const target=this.owner.filesystem.authorize(root,candidate.relative,'read'),info=fs.lstatSync(target,{bigint:true});
        if(!info.isFile()||info.nlink!==1n||info.size>BigInt(Number.MAX_SAFE_INTEGER)||Number(info.mtimeMs)<cutoff)continue;
        const id=fingerprint(`${this.owner.instance.id}\0${candidate.relative}`).slice(0,32),fileFingerprint=fingerprint(`${candidate.relative}\0${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`);
        seen.add(id);const previous=db.prepare(`SELECT ${columns} FROM history_index WHERE id=? AND instance_id=?`).get(id,this.owner.instance.id) as HistoryEntry|undefined;
        let projectId=previous?.projectId||this.project([],candidate.relative);
        if((!previous||previous.fingerprint!==fileFingerprint||!projectId)&&sampleBudget>0)try {
          const range=this.owner.filesystem.readRange(root,candidate.relative,0,Math.min(64*1024,sampleBudget));sampleBudget-=range.buffer.length;
          const complete=range.nextOffset===range.total?range.buffer:range.buffer.subarray(0,Math.max(0,range.buffer.lastIndexOf(10)+1));
          projectId=this.project(parseTranscript(complete.toString('utf8')).cwdCandidates,candidate.relative);
        }catch{skipped++;}
        db.prepare('INSERT INTO history_index VALUES (?,?,?,?,?,?,?,?,?,?,?,0) ON CONFLICT(id) DO UPDATE SET project_id=excluded.project_id,mtime=excluded.mtime,size=excluded.size,fingerprint=excluded.fingerprint,indexed_at=excluded.indexed_at').run(id,this.owner.instance.id,candidate.sessionId,candidate.agentId,candidate.agentId?'subagent':'session',projectId,candidate.relative,Number(info.mtimeMs),Number(info.size),fileFingerprint,new Date().toISOString());
        if(previous?.fingerprint!==fileFingerprint)db.prepare('DELETE FROM history_fts WHERE instance_id=? AND id=?').run(this.owner.instance.id,id);
        if(this.contentIndexing&&!db.prepare('SELECT 1 FROM history_fts WHERE instance_id=? AND id=?').get(this.owner.instance.id,id)) {
          if(contentBudget<=0){this.dirty=true;db.prepare('UPDATE history_index SET content_partial=1 WHERE id=?').run(id);continue;}
          const entry=this.row(id),text:string[]=[];let offset:number|null=0,bytes=0,partial=false;
          while(offset!==null&&bytes<1024*1024&&contentBudget>0) {
            const page=this.page(root,entry,offset,Math.min(256*1024,1024*1024-bytes,contentBudget));bytes+=page.readBytes;contentBudget-=page.readBytes;offset=page.nextOffset;partial ||=page.warnings.length>0;
            text.push(...page.events.filter(event=>event.kind!=='unknown').map(event=>`${event.label}\n${event.text}`));if(page.readBytes===0)break;
          }
          db.prepare('INSERT INTO history_fts(id,instance_id,content) VALUES (?,?,?)').run(id,this.owner.instance.id,redactText(text.join('\n')).slice(0,1024*1024));
          db.prepare('UPDATE history_index SET content_partial=? WHERE id=?').run(Number(partial||offset!==null),id);
        }
      }catch{skipped++;}
      if(index%10===0)await new Promise<void>(resolve=>setImmediate(resolve));
    }
    if(this.disposed)return;
    if(incomplete)this.warnings.push('Discovery reached a safety limit or an unavailable directory; some metadata may be missing.');
    if(skipped)this.warnings.push(`${skipped} changed, linked, oversized or unreadable sources were skipped.`);
    if(sampleBudget<=0)this.warnings.push('Project metadata sampling reached its byte limit; some project associations may be unavailable.');
    if(contentBudget<=0)this.warnings.push('Content indexing reached its work budget and will continue on a later refresh.');
    this.prune(incomplete?undefined:seen);this.lastScan=new Date().toISOString();
  }
  private prune(seen?:Set<string>) {
    const db=this.owner.store.database,cutoff=Date.now()-this.retentionDays*86400000;
    const rows=db.prepare('SELECT id,relative_path AS relativePath,mtime FROM history_index WHERE instance_id=?').all(this.owner.instance.id) as {id:string;relativePath:string;mtime:number}[];
    for(const row of rows) {
      let invalid=false;try{this.owner.filesystem.authorize(this.root(),row.relativePath,'read');}catch{invalid=true;}
      if(row.mtime<cutoff||invalid||(seen&&!seen.has(row.id)))db.transaction(()=>{db.prepare('DELETE FROM history_fts WHERE instance_id=? AND id=?').run(this.owner.instance.id,row.id);db.prepare('DELETE FROM history_index WHERE instance_id=? AND id=?').run(this.owner.instance.id,row.id);})();
    }
    db.prepare('DELETE FROM observed_agents WHERE instance_id=? AND received_at<?').run(this.owner.instance.id,new Date(cutoff).toISOString());
  }
  list(filter:HistoryFilter={}):HistorySnapshot {
    const params:(string|number)[]=[this.owner.instance.id],where=['h.instance_id=?'];
    if(filter.projectId){where.push('h.project_id=?');params.push(filter.projectId);}
    if(filter.after!==undefined){where.push('h.mtime>=?');params.push(filter.after);}
    if(filter.before!==undefined){where.push('h.mtime<=?');params.push(filter.before);}
    if(filter.query){
      if(filter.content){if(!this.contentIndexing)throw new AppError('content_search_disabled',409);where.push('h.id IN (SELECT id FROM history_fts WHERE history_fts MATCH ? AND instance_id=?)');params.push('"'+filter.query.replaceAll('"','""')+'"',this.owner.instance.id);}
      else{where.push('(h.session_id LIKE ? ESCAPE \'\\\' OR h.relative_path LIKE ? ESCAPE \'\\\')');const query='%'+filter.query.replace(/[\\%_]/g,match=>'\\'+match)+'%';params.push(query,query);}
    }
    const rows=this.owner.store.database.prepare(`SELECT ${columns.split(',').map(column=>'h.'+column).join(',')} FROM history_index h WHERE ${where.join(' AND ')} ORDER BY h.mtime DESC,h.id LIMIT 101 OFFSET ?`).all(...params,filter.offset||0) as HistoryEntry[];
    return {entries:rows.slice(0,100).map(item=>({...item,contentPartial:Boolean(item.contentPartial)})),contentIndexing:this.contentIndexing,metadataIndexing:this.metadataIndexing,retentionDays:this.retentionDays,warnings:this.warnings,hasMore:rows.length>100,lastScan:this.lastScan};
  }
  async read(id:string,offset=0,version?:string):Promise<TranscriptPage> {
    await this.refresh();const entry=this.row(id);
    if((offset>0&&!version)||(version&&version!==entry.fingerprint))throw new AppError('transcript_changed',409);
    const page=this.page(this.root(),entry,offset);
    return {entry,events:page.events,nextOffset:page.nextOffset,warnings:['JSONL formats are version-dependent; only recognized text/tool blocks are interpreted.',...page.warnings],observedSessionId:entry.sessionId};
  }
  async maintain(action:'enable-fts'|'disable-fts'|'clear'|'rebuild'|'cleanup',retentionDays?:number) {
    if(this.pending)await this.pending;if(this.disposed)throw new AppError('runtime_disposed',503);
    const db=this.owner.store.database;
    if(retentionDays!==undefined){if(!Number.isInteger(retentionDays)||retentionDays<1||retentionDays>3650)throw new AppError('invalid_retention');this.set('historyRetentionDays',String(retentionDays));}
    if(action==='enable-fts')this.set('transcriptContentIndexing','true');
    if(action==='disable-fts'||action==='clear')db.prepare('DELETE FROM history_fts WHERE instance_id=?').run(this.owner.instance.id);
    if(action==='disable-fts')this.set('transcriptContentIndexing','false');
    if(action==='clear'){db.prepare('DELETE FROM history_index WHERE instance_id=?').run(this.owner.instance.id);this.set('historyIndexPaused','true');this.warnings=['Index cleared. Rebuild to resume metadata indexing. Source files remain untouched.'];return this.list();}
    if(action==='rebuild'){this.set('historyIndexPaused','false');db.prepare('DELETE FROM history_fts WHERE instance_id=?').run(this.owner.instance.id);}
    if(action==='cleanup')this.prune();
    this.dirty=true;await this.refresh(true);return this.list();
  }
}
