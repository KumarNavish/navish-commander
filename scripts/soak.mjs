#!/usr/bin/env node
/** Endurance test of the local server: node scripts/soak.mjs [calls] [in flight] [kills]. Mixed calls at once, checked answers, and a server that is killed in the middle. */
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import {spawnSync} from 'node:child_process';import {setTimeout as sleep} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
const [N=2000,W=32,KILLS=6]=process.argv.slice(2).map(Number),root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'soak-'))),work=root+'/w';fs.mkdirSync(work);
const env={PATH:process.env.PATH,HOME:root,NAVISH_STATE_DIR:root+'/s',NAVISH_CONFIG_DIR:root+'/c',NAVISH_DATA_DIR:root+'/d',NAVISH_RESULT_FORMAT:'structured'};
let c,t,gen=0;const start=async()=>{t=new StdioClientTransport({command:process.execPath,args:['src/server.mjs'],env,stderr:'ignore'});c=new Client({name:'soak',version:'1'});await c.connect(t);gen++;};await start();
const rss=()=>Number(spawnSync('ps',['-o','rss=','-p',String(t.pid)],{encoding:'utf8'}).stdout)/1024,ms={},bad=[],lost=[];let done=0,retried=0,uncertain=0;
const call=async(name,args)=>{const s=Date.now(),r=await c.callTool({name:'commander_'+name,arguments:args});(ms[name]??=[]).push(Date.now()-s);return r.structuredContent??JSON.parse(r.content[0].text);};
const kinds=[
  async k=>{const v='v'+k,r=await call('start_process',{callId:'p'+k,command:`echo ${v} >> ${work}/run.txt; echo ${v}`});return r.state==='completed'&&JSON.stringify(r).includes(v)||r;},
  async k=>{const r=await call('write_file',{callId:'w'+k,path:`${work}/log.txt`,content:`line ${k}\n`,mode:'append'});return r.state==='completed'||r.bytes>0||r;},
  async k=>{const f=`${work}/f${k}`,text=crypto.randomBytes(3000).toString('hex');fs.writeFileSync(f,text+'\nend '+k);const r=await call('read_file',{path:f});return JSON.stringify(r).includes(text)||'read differs';},
  async k=>{const r=await call('list_directory',{path:work,depth:1});return /"f\d+"/.test(JSON.stringify(r))||JSON.stringify(r).includes('/f')||k<40||r;},
  async k=>{const r=await call('start_process',{callId:'x'+k,command:`exit ${k%7}`});return (r.result??r).exitCode===k%7||r;}];
const first=rss();let k=0;const kills=new Set(Array.from({length:KILLS},(_,i)=>Math.floor(N*(i+1)/(KILLS+1))));let restarting=null;
const worker=async()=>{while(k<N){const me=k++;if(kills.has(me)){restarting=(async()=>{process.kill(t.pid,'SIGKILL');await sleep(30);await start();})();await restarting;restarting=null;}
  for(let tries=0;;tries++){if(restarting)await restarting;const g=gen;try{const ok=await Promise.race([kinds[me%5](me),(async()=>{while(gen===g)await sleep(50);throw Error('server gone');})()]);if(ok===true)done++;else if(/uncertain/i.test(JSON.stringify(ok)))uncertain++;else bad.push([me,JSON.stringify(ok).slice(0,200)]);break;}catch(e){if(/uncertain/i.test(e.message)){uncertain++;break;}if(tries>6){lost.push([me,e.message]);break;}retried++;await sleep(40);}}}};
const s=Date.now();await Promise.all(Array.from({length:W},worker));const wall=(Date.now()-s)/1000,last=rss();
const lines=f=>{try{return fs.readFileSync(work+'/'+f,'utf8').trim().split('\n');}catch{return [];}},twice=l=>l.length-new Set(l).size,q=(l,p)=>l.sort((a,b)=>a-b)[Math.floor(l.length*p)];
console.log(JSON.stringify({calls:N,inFlight:W,seconds:+wall.toFixed(1),perSecond:Math.round(N/wall),right:done,wrong:bad.length,lost:lost.length,uncertain,repeatedAfterKill:retried,kills:KILLS,commandsRunTwice:twice(lines('run.txt')),linesWrittenTwice:twice(lines('log.txt')),memoryMb:[Math.round(first),Math.round(last)]}));
for(const n in ms)console.log(`  ${n.padEnd(16)} ${String(ms[n].length).padStart(5)} calls, median ${q(ms[n],.5)} ms, 95% below ${q(ms[n],.95)} ms`);for(const b of [...bad,...lost].slice(0,6))console.log('  !',b.join(' '));
await c.close();fs.rmSync(root,{recursive:true,force:true});process.exit(bad.length+lost.length+twice(lines('run.txt'))+twice(lines('log.txt'))?1:0);
