import fs from 'node:fs';
import path from 'node:path';
const args=process.argv.slice(2);
const config=process.env.CLAUDE_CONFIG_DIR;
const file=name=>path.join(config,`fixture-${name}`);
const sessions=()=>fs.existsSync(file('sessions.json'))?JSON.parse(fs.readFileSync(file('sessions.json'),'utf8')):[];
const save=value=>fs.writeFileSync(file('sessions.json'),JSON.stringify(value));
if(process.env.ACC_TESTING==='1')fs.appendFileSync(file('invocations.jsonl'),JSON.stringify({args,cwd:process.cwd()})+'\n');
if(args[0]==='--version')console.log('2.1.303 (Fake Claude)');
else if(args[0]==='plugin' && args[1]==='list') { const file=path.join(process.env.CLAUDE_CONFIG_DIR,'fixture-plugins.json');console.log(fs.existsSync(file)?fs.readFileSync(file,'utf8'):'[]'); }
else if(args[0]==='agents') {if(fs.existsSync(file('fail-poll'))){console.error('Synthetic unavailable');process.exitCode=1;}else console.log(JSON.stringify(sessions()));}
else if(args[0]==='daemon'){if(fs.existsSync(file('daemon-fail'))){console.error('Synthetic daemon unavailable');process.exitCode=1;}else console.log('Fixture daemon available');}
else if(args[0]==='logs')console.log('Synthetic output <script>untrusted()</script>\nAuthorization: Bearer PRIVATE_FIXTURE_TOKEN');
else if(['stop','respawn','rm'].includes(args[0])) {const rows=sessions();const found=rows.find(item=>item.id===args[1]);if(!found)process.exitCode=1;else if(args[0]==='rm')save(rows.filter(item=>item!==found));else{found.state=args[0]==='stop'?'stopped':'working';found.status=args[0]==='stop'?undefined:'busy';save(rows);}}
else if(args[0]==='--bg') {
  if(fs.existsSync(file('untrusted'))){console.error('Workspace not trusted');process.exitCode=1;}
  else{const rows=sessions();rows.push({id:`fixture-${rows.length+1}`,kind:'background',startedAt:Date.now(),cwd:process.cwd(),state:'working',status:'busy',name:'Synthetic dispatched task'});save(rows);console.log('Synthetic background accepted');}
}
else { console.error('Unsupported fake operation'); process.exitCode=1; }
