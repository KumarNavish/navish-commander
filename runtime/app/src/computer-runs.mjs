/**
 * Long computer work in one call: the same steps for a list of records, or more than one call can wait for.
 * A separate process does the work, so it goes on when the agent's program ends. A journal says before each record that it begins and after it
 * how it ended. After a crash the record in progress is reported as uncertain and is never done again by itself.
 */
import crypto from 'node:crypto';import fs from 'node:fs';import path from 'node:path';import {spawn,spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';import {setTimeout as sleep} from 'node:timers/promises';
import {prepareNodeRuntime} from './process.mjs';import {withStateTransaction} from './state-lock.mjs';
const fail=(code,message,extra={})=>Object.assign(new Error(message),{code,dispatched:false,...extra}),WORKER=fileURLToPath(new URL('./computer-worker.mjs',import.meta.url));
export const runsDir=P=>path.join(P.stateRoot,'computer-runs');
const json=(file,value)=>{const t=file+'.new-'+process.pid;fs.writeFileSync(t,JSON.stringify(value),{mode:0o600});fs.renameSync(t,file);},read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
/** Rows of a CSV or TSV text. Quotes may hold separators, quotes and line breaks. */
export function table(text,sep){
  const out=[];let row=[],cell='',quoted=false;const t=text.replace(/^\uFEFF/,'');sep??=(t.split('\n',1)[0].match(/\t/g)?'\t':(t.split('\n',1)[0].match(/;/g)?.length??0)>(t.split('\n',1)[0].match(/,/g)?.length??0)?';':',');
  for(let i=0;i<t.length;i++){const c=t[i];
    if(quoted){if(c==='"'){if(t[i+1]==='"'){cell+='"';i++;}else quoted=false;}else cell+=c;}
    else if(c==='"'&&!cell)quoted=true;else if(c===sep){row.push(cell);cell='';}else if(c==='\n'||c==='\r'){if(c==='\r'&&t[i+1]==='\n')i++;row.push(cell);cell='';if(row.some(x=>x!==''))out.push(row);row=[];}else cell+=c;}
  row.push(cell);if(row.some(x=>x!==''))out.push(row);if(quoted)throw fail('BAD_TABLE','the table ends inside quotes');return out;
}
/** The records of `each`: a list, or a CSV, TSV or JSON file whose first line names the values. */
export function records(each,resolve=p=>path.resolve(p)){
  let list=each;
  if(typeof each==='string'){const file=resolve(each.replace(/^~(?=\/)/,process.env.HOME??'~')),text=fs.readFileSync(file,'utf8');
    if(/\.json$/i.test(file))list=JSON.parse(text);else{const [head,...rows]=table(text,/\.tsv$/i.test(file)?'\t':undefined);const names=head.map(h=>h.trim());if(new Set(names).size!==names.length)throw fail('BAD_TABLE','two columns have the same name');
      list=rows.map((r,k)=>{if(r.length>names.length)throw fail('BAD_TABLE',`line ${k+2} has more values than the first line has names`);return Object.fromEntries(names.map((n,j)=>[n,r[j]??'']));});}}
  if(!Array.isArray(list)||!list.length||list.some(r=>!r||typeof r!=='object'||Array.isArray(r)))throw fail('BAD_TABLE','each needs a list of records');
  if(list.length>5000)throw fail('BAD_TABLE',`${list.length} records are too many for one run; the limit is 5000`);return list;
}
/** When a process began. Together with its number this says for sure whether it is still the same one. */
const born=pid=>{const r=spawnSync('ps',['-o','lstart=','-p',String(pid)],{encoding:'utf8',env:{...process.env,LC_ALL:'C'}});return r.status===0?r.stdout.trim():'';};
const working=dir=>{try{const w=read(path.join(dir,'worker.json'));return !!w.born&&born(w.pid)===w.born;}catch{return false;}};
export function journal(dir){
  const s={open:new Map(),done:new Map()};let text='';try{text=fs.readFileSync(path.join(dir,'journal.jsonl'),'utf8');}catch{/* not begun */}
  for(const l of text.split('\n')){if(!l)continue;let e;try{e=JSON.parse(l);}catch{continue;}/* the last line of a crash */if(e.begin!==undefined)s.open.set(e.begin,null);else if(e.step!==undefined&&e.end===undefined)s.open.set(e.k??[...s.open.keys()].at(-1),e);else if(e.end!==undefined){s.done.set(e.end,e);s.open.delete(e.end);}else if(e.uncertain!==undefined){s.done.set(e.uncertain,{end:e.uncertain,state:'uncertain',why:e.why});s.open.delete(e.uncertain);}}
  return s;
}
function begin(dir){
  const node=prepareNodeRuntime();if(!node.available)throw fail('NO_NODE',node.reason);
  const c=spawn(node.executable,[WORKER,dir],{detached:true,stdio:'ignore'});c.on('error',()=>{});json(path.join(dir,'worker.json'),{pid:c.pid,born:born(c.pid)});c.unref();
}
export function launch(plan,args,P){
  const all=runsDir(P);fs.mkdirSync(all,{recursive:true,mode:0o700});
  for(const f of fs.readdirSync(all)){const d=path.join(all,f);try{if(Date.now()-fs.statSync(d).mtimeMs>14*864e5&&!working(d))fs.rmSync(d,{recursive:true,force:true});}catch{/* somebody else removed it */}}
  const id=args.callId?'r-'+crypto.createHash('sha256').update(String(args.callId)).digest('hex').slice(0,10):'r-'+crypto.randomBytes(5).toString('hex'),dir=path.join(all,id);
  try{fs.mkdirSync(dir,{mode:0o700});}catch(e){if(e.code==='EEXIST')return id;throw e;}              // The same call again: this run exists.
  json(path.join(dir,'plan.json'),plan);begin(dir);return id;
}
export async function follow(args,P){
  const started=Date.now();if(!/^r-[0-9a-f]{10}$/.test(args.run))throw fail('NO_SUCH_RUN',args.run);
  const dir=path.join(runsDir(P),args.run);if(!fs.existsSync(path.join(dir,'plan.json')))throw fail('NO_SUCH_RUN',`there is no run ${args.run}`);
  const plan=read(path.join(dir,'plan.json')),total=plan.each?.length??1,result=()=>{try{return read(path.join(dir,'result.json'));}catch{return null;}};
  if(args.stop)fs.writeFileSync(path.join(dir,'stop'),'');
  // One agent only may take the run up again. Whether somebody works on it, what is open and who does it now is decided in one piece:
  // the lock is shared by all processes and ends with its owner. Whoever comes second sees a worker and only follows.
  if(args.resume)withStateTransaction(P,()=>{
    if(working(dir)||result()?.state==='done')return;const j=journal(dir);
    for(const [k,at] of j.open)fs.appendFileSync(path.join(dir,'journal.jsonl'),JSON.stringify({uncertain:k,why:`interrupted ${at?`at step ${at.step} of ${at.of}, ${at.do}`:'before its first step'}; look whether it was done`})+'\n');
    for(const f of ['result.json','stop'])fs.rmSync(path.join(dir,f),{force:true});begin(dir);
  });
  const end=started+Math.min(args.timeout_ms??18000,20000);let r;
  while(!(r=result())&&Date.now()<end){if(!working(dir)){await sleep(150);if(!(r=result()))break;}await sleep(120);}
  const j=journal(dir),state=r?.state??(working(dir)?'running':'interrupted'),count=s=>[...j.done.values()].filter(e=>e.state===s).length,ok=count('ok'),lines=[];
  const bad=[...j.done.values()].filter(e=>e.state!=='ok'),label=k=>`${k+1}${plan.each?' '+String(Object.values(plan.each[k]??{})[0]??'').slice(0,50):''}`;
  for(const e of bad.slice(0,30))lines.push(`${label(e.end)}: ${e.state}${e.step?' at '+e.step:''}${e.why?' — '+e.why:''}`);if(bad.length>30)lines.push(`… ${bad.length-30} more like this`);
  if(state==='interrupted')for(const k of j.open.keys())lines.push(`${label(k)}: uncertain — the work was interrupted here. Look whether it was done; resume goes on with the other records and never repeats this one`);
  // What the steps read, as a table; a long one stays in a file.
  const reads=[...j.done.values()].filter(e=>e.read?.length).sort((a,b)=>a.end-b.end);let file;
  if(reads.length&&state!=='running'){const names=plan.each?Object.keys(plan.each[0]):[],cell=v=>/["\t\n\r]/.test(v)?'"'+v.replaceAll('"','""')+'"':v,t=[[...names,...reads[0].read.map((_,k)=>'read '+(k+1))],...reads.map(e=>[...names.map(n=>String(plan.each[e.end][n]??'')),...e.read])].map(r=>r.map(cell).join('\t')).join('\n')+'\n';
    file=path.join(dir,'read.tsv');fs.writeFileSync(file,t,{mode:0o600});const max=args.maxChars??5000;lines.push(t.length<=max?'Read:\n'+t.trimEnd():`Read (the first lines; everything is in the file):\n${t.slice(0,max).replace(/\n[^\n]*$/,'')}`);}
  if(r?.text&&!plan.each)lines.push(r.text);else if(r?.text&&state!=='done')lines.push(r.text);
  const spent=[...j.done.values()].map(e=>e.ms).filter(Boolean),each=spent.length?spent.reduce((a,b)=>a+b,0)/spent.length:null;
  return {computer:true,head:{state,run:args.run,...(plan.each?{records:`${j.done.size}/${total}`,ok,...(bad.length?{notOk:bad.length}:{})}:{}),...(state==='running'&&each?{secondsLeft:Math.round(each*(total-j.done.size)/(plan.parallel??1)/1000)}:{}),...(r?.code?{code:r.code,why:r.why}:{}),...(file?{file}:{}),ms:Date.now()-started},text:lines.join('\n')};
}
