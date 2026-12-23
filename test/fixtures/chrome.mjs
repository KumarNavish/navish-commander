/** A Chrome of its own for tests: an empty profile, no window, no network listener. Speaks to it through a pipe. */
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn} from 'node:child_process';
export const findChrome=()=>[process.env.CHROMIUM_BIN,'/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser'].find(f=>f&&fs.existsSync(f));
export async function startChrome(exe=findChrome()){
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'nc-chrome-')),c=spawn(exe,['--headless=new','--remote-debugging-pipe','--no-sandbox','--no-first-run','--disable-gpu','--disable-dev-shm-usage','--window-size=1280,900','--host-resolver-rules=MAP * 127.0.0.1','--no-proxy-server','--user-data-dir='+profile,'about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe']});
  const waits=new Map(),sessions=new Map();let n=0,rest='';c.stdio[4].setEncoding('utf8');const opened=[];
  c.stdio[4].on('data',d=>{rest+=d;let i;while((i=rest.indexOf('\0'))>=0){const m=JSON.parse(rest.slice(0,i));rest=rest.slice(i+1);
    if(m.id){const w=waits.get(m.id);waits.delete(m.id);m.error?w?.no(new Error(m.error.message)):w?.ok(m.result);}
    else if(m.method==='Target.targetCreated'&&m.params.targetInfo.type==='page')opened.push(m.params.targetInfo);
    else if(m.method==='Target.detachedFromTarget'){const s=sessions.get(m.params.sessionId);if(s)s.dead=true;for(const [id,w] of waits)if(w.session===m.params.sessionId){waits.delete(id);w.no(new Error('Target closed'));}}
    else if(m.sessionId)sessions.get(m.sessionId)?.events.push(m);}});
  c.stdio[3].on('error',()=>{});
  const send=(method,params={},sessionId)=>new Promise((ok,no)=>{if(sessions.get(sessionId)?.dead)return no(new Error('Target closed'));const id=++n;waits.set(id,{ok,no,session:sessionId});c.stdio[3].write(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})})+'\0');});
  await send('Target.setDiscoverTargets',{discover:true});const known=new Set();
  const attach=async targetId=>{known.add(targetId);const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true}),s={events:[],dead:false};sessions.set(sessionId,s);
    return {targetId,session:sessionId,cdp:(m,p)=>send(m,p,sessionId),events:async()=>s.events.splice(0),dialog:(accept,promptText)=>send('Page.handleJavaScriptDialog',{accept,...(promptText!==undefined?{promptText}:{})},sessionId),close:()=>send('Target.closeTarget',{targetId})};};
  return {send,newTab:async()=>attach((await send('Target.createTarget',{url:'about:blank'})).targetId),popup:async raw=>{const t=opened.find(t=>t.openerId===raw.targetId&&!known.has(t.targetId));return t?attach(t.targetId):null;},
    close:async()=>{if(c.exitCode!==null||c.signalCode)return;const gone=new Promise(ok=>c.once('exit',ok));c.kill();await gone;fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});}};
}
