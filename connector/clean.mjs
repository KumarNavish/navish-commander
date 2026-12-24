#!/usr/bin/env node
/**
 * The daily clean-up of Commander's own files. A plain program: no model, no tokens. The updater starts it once a day, whoever uses Commander.
 * It removes records of finished work that nobody asks for any more, and old versions of Commander. It never touches anything outside its own two folders,
 * nothing that still runs, nothing whose outcome is uncertain, and nothing younger than the limits below.
 *   node clean.mjs --now [--dry]
 */
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
const DAY=864e5,AGES={sessions:14,receipts:30,searches:30,'agent-batches':30,'browser-jobs':30},NEVER=/casepath|mobiliar/i,MOST=4000;
const read=f=>{try{return JSON.parse(fs.readFileSync(f,'utf8'));}catch{return null;}};
const alive=pid=>{if(!Number.isInteger(pid)||pid<2)return false;try{process.kill(pid,0);return true;}catch(e){return e.code==='EPERM';}};
/** Finished for certain? What cannot be read or is unclear stays. */
const over={
  sessions:p=>{const m=read(path.join(p,'meta.json'));return !!m&&typeof m.state==='string'&&!['running','unknown','uncertain'].includes(m.state)&&!alive(m.pid)&&!alive(m.helperPid);},
  receipts:(p,uncertain)=>{const r=read(p);return !!r&&['completed','failed'].includes(r.state)&&!uncertain.has(r.callId);},
  other:p=>{try{return fs.lstatSync(p).isDirectory()||!/"(running|uncertain)"/.test(fs.readFileSync(p,'utf8'));}catch{return false;}},
};
export function clean({base,state,now=Date.now(),dry=false,processes=()=>spawnSync('ps',['-axo','command='],{encoding:'utf8',maxBuffer:1<<26}).stdout}){
  const done={},drop=p=>{if(!dry)fs.rmSync(p,{recursive:true,force:true});},count=k=>{done[k]=(done[k]??0)+1;};
  const q=read(path.join(state,'uncertain-resources.json')),uncertain=new Set(Object.values(q?.resources??{}).flatMap(x=>[x.callId,...(x.callIds??[])]));
  for(const [kind,days] of Object.entries(AGES)){
    const dir=path.join(state,kind);let n=0,names=[];try{names=fs.readdirSync(dir);}catch{continue;}
    for(const name of names){
      if(n>=MOST)break; // the rest tomorrow: never a long burst of work on this computer
      const p=path.join(dir,name);let s;try{s=fs.lstatSync(p);}catch{continue;}
      if(s.isSymbolicLink()||NEVER.test(name)||now-Math.max(s.mtimeMs,s.ctimeMs)<days*DAY||!(over[kind]??over.other)(p,uncertain))continue;
      drop(p);n++;count(kind);
    }
  }
  // Old versions: the installed one, the one before it, the three newest and every one that still runs stay.
  const releases=path.join(base,'releases'),real=p=>{try{return fs.realpathSync(p);}catch{return '';}},current=real(path.join(base,'current')),ps=processes();
  if(current&&ps&&path.dirname(current)===real(releases)){
    const all=fs.readdirSync(releases).map(n=>path.join(real(releases),n)).filter(p=>/^[a-f0-9]{16}$/.test(path.basename(p))).map(p=>({p,t:fs.lstatSync(p).mtimeMs})).sort((a,b)=>b.t-a.t);
    const keep=new Set([current,real(read(path.join(base,'installation.json'))?.previousRelease??''),...all.slice(0,3).map(x=>x.p)]);
    for(const {p,t} of all)if(!keep.has(p)&&now-t>DAY&&!ps.includes(path.basename(p))){drop(p);count('versions');}else keep.add(p);
    const libraries=path.join(base,'libraries'),used=new Set([...keep].map(p=>path.dirname(real(path.join(p,'node_modules')))));let sets=[];try{sets=fs.readdirSync(libraries);}catch{}
    for(const n of sets){const p=path.join(real(libraries),n);if(/^[a-f0-9]{16}$/.test(n)&&!used.has(p)&&now-fs.lstatSync(p).mtimeMs>7*DAY){drop(p);count('libraries');}}
  }
  return done;
}
/** Called often, works once a day. The note is written first, so a clean-up that fails is not repeated all day. */
export function daily({base,state,force=false,dry=false}){
  const file=path.join(base,'clean.json');if(!force&&Date.now()-Date.parse(read(file)?.at??0)<DAY)return null;
  const note=x=>{if(dry)return;fs.writeFileSync(file+'.new',JSON.stringify(x));fs.renameSync(file+'.new',file);},at=new Date().toISOString();note({at});
  try{os.setPriority(19);}catch{}
  const t=Date.now(),removed=clean({base,state,dry}),r={at,removed,seconds:Math.round((Date.now()-t)/100)/10};note(r);return r;
}
if(process.argv[1]&&fs.realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  const home=os.homedir(),base=process.env.NAVISH_UPDATE_BASE||path.join(home,'.local/share/navish-chatgpt-connector'),state=process.env.NAVISH_STATE_DIR||path.join(home,'.local/state/navish-commander');
  console.log(JSON.stringify(daily({base,state,force:process.argv.includes('--now'),dry:process.argv.includes('--dry')})??{state:'done-today'}));
}
