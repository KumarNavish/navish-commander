#!/usr/bin/env node
/** Does one long run of computer work. Started by computer-runs.mjs with the folder of the run. */
import fs from 'node:fs';import path from 'node:path';
import {ensureBase,paths} from './config.mjs';import {perform} from './computer.mjs';import {journal} from './computer-runs.mjs';
const dir=process.argv[2],P=ensureBase(paths()),plan=JSON.parse(fs.readFileSync(path.join(dir,'plan.json'),'utf8')),j=journal(dir),log=fs.openSync(path.join(dir,'journal.jsonl'),'a',0o600);
// Written down for good before the record begins. Without this, a crash could not tell what was in progress.
const note=(e,sync=true)=>{fs.writeSync(log,JSON.stringify(e)+'\n');if(sync)fs.fsyncSync(log);};
let out;
try{out=await perform(plan,P,{note,from:j.done.size?Math.max(...j.done.keys())+1:0,failed:[...j.done.values()].filter(e=>e.state==='failed').length,stopped:()=>fs.existsSync(path.join(dir,'stop'))});}
catch(e){out={head:{state:'stopped',code:e.code??'FAILED',why:e.message},text:''};}
const file=path.join(dir,'result.json');fs.writeFileSync(file+'.new',JSON.stringify({state:out.head.state,code:out.head.code,why:out.head.why,text:out.text}),{mode:0o600});fs.renameSync(file+'.new',file);process.exit(0);
