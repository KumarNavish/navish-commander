#!/usr/bin/env node
/** Random tasks in an unruly app: node scripts/computer-fuzz.mjs [runs] [first seed] [--no-verify]. Prints what went wrong, with the seeds. */
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {randomApp,randomTask,judge} from '../test/fixtures/random-app.mjs';import {act} from '../runtime/app/src/computer.mjs';import {paths,ensureBase} from '../runtime/app/src/config.mjs';
delete process.env.NAVISH_COMPUTER_SOCKET;
const n=Number(process.argv[2]??500),first=Number(process.argv[3]??1),verify=!process.argv.includes('--no-verify'),chaos=Number(/--chaos=([\d.]+)/.exec(process.argv.join(' '))?.[1]??1),root=fs.mkdtempSync(path.join(os.tmpdir(),'cf-')),sum={runs:0,steps:0,wrong:0,double:0,missing:0,stopped:0,intruder:0,crashed:0},codes={},bad=[],ms=[];
async function one(seed){
  const home=path.join(root,String(seed)),P=ensureBase(paths({HOME:home,NAVISH_STATE_DIR:home+'/s',NAVISH_CONFIG_DIR:home+'/c',NAVISH_DATA_DIR:home+'/d'})),app=await randomApp(path.join(P.stateRoot,'computer.sock'),seed,{verify,chaos});
  const task=randomTask(seed,[...app.people()]);sum.runs++;sum.steps+=task.steps.length;let r;
  try{r=await act({app:'Unruly',steps:task.steps},P);await new Promise(ok=>setTimeout(ok,60));}catch(e){sum.crashed++;bad.push([seed,'crash',e.code??e.message]);await app.close();return;}
  const j=judge(app.log,task.want,r);ms.push(r.head.ms);for(const k in j)sum[k]+=j[k];if(r.head.code)codes[r.head.code]=(codes[r.head.code]??0)+1;
  if(j.wrong||j.double||j.missing||j.intruder)bad.push([seed,Object.entries(j).filter(x=>x[1]).map(x=>x.join(':')).join(' '),r.head.why??'']);
  await app.close();fs.rmSync(home,{recursive:true,force:true});
}
let k=0;await Promise.all(Array.from({length:Math.min(n,40)},async()=>{while(k<n)await one(first+k++);}));
ms.sort((a,b)=>a-b);console.log(JSON.stringify({...sum,codes,medianMs:ms[ms.length>>1],p95Ms:ms[Math.floor(ms.length*.95)]}));for(const b of bad.slice(0,12))console.log(b.join(' | ').slice(0,220));
fs.rmSync(root,{recursive:true,force:true});process.exit(sum.wrong+sum.double+sum.missing+sum.crashed+sum.intruder?1:0);
