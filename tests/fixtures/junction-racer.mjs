import fs from 'node:fs';
const [target,held,outside]=process.argv.slice(2);
let attempts=0,swaps=0;
function restore(){try{if(fs.existsSync(held)){try{fs.unlinkSync(target);}catch{}fs.renameSync(held,target);}}catch{}}
const timer=setInterval(()=>{attempts++;try{fs.renameSync(target,held);swaps++;try{fs.symlinkSync(outside,target,'junction');}finally{restore();}}catch{restore();}},1);
process.send?.({ready:true});
process.on('message',()=>{clearInterval(timer);restore();process.send?.({attempts,swaps});process.disconnect();});
