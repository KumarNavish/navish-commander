#!/usr/bin/env node
/**
 * What every local client starts: Claude Code, Antigravity, the Claude desktop extension and others. It passes the messages between the client and the
 * installed Commander. When a new version is installed, it changes over between two calls and tells the client that the tools may be new.
 * No client has to be restarted, and none needs an update of its own.
 *   node src/live.mjs            the installed version, or this folder if none is installed
 */
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn} from 'node:child_process';import {createInterface} from 'node:readline';import {fileURLToPath} from 'node:url';
const here=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),link=process.env.NAVISH_CURRENT||path.join(os.homedir(),'.local/share/navish-chatgpt-connector/current');
const newest=()=>{try{const r=fs.realpathSync(link);if(fs.existsSync(path.join(r,'src/server.mjs')))return r;}catch{/* nothing installed */}return here;};
let node=process.execPath;
// Inside the Claude app this file runs in Electron, and there the executable is the app itself.
if(process.versions.electron||!/node(\.exe)?$/i.test(path.basename(node))){const {prepareNodeRuntime}=await import('../runtime/app/src/process.mjs');const r=prepareNodeRuntime();if(!r.available){console.error(r.reason);process.exit(1);}node=r.executable;}
const say=m=>process.stderr.write(JSON.stringify(m)+'\n'),toClient=line=>process.stdout.write(line+'\n');
let hello=null,ready=null,inner=null,switching=false,failed=null,good=null;const waiting=new Map(),held=[];
function start(release){
  const c=spawn(node,[path.join(release,'src/server.mjs'),...process.argv.slice(2)],{stdio:['pipe','pipe','inherit'],env:process.env}),s={c,release,first:new Map(),over:false};
  c.stdin.on('error',()=>{});c.on('error',()=>{});
  createInterface({input:c.stdout,crlfDelay:Infinity}).on('line',line=>{
    let m=null;try{m=JSON.parse(line);}catch{/* pass it on as it is */}
    if(m&&m.id!==undefined&&!m.method){const own=s.first.get(m.id);if(own){s.first.delete(m.id);own(m);return;}waiting.delete(JSON.stringify(m.id));}
    if(s===inner)toClient(line);if(!waiting.size)turn();
  });
  c.on('exit',code=>{s.over=true;for(const own of s.first.values())own(null);if(s!==inner)return;
    // The engine died. Calls in progress have an unknown result; the client hears that and does not wait for ever. Then a new engine takes over.
    for(const id of waiting.keys())toClient(JSON.stringify({jsonrpc:'2.0',id:JSON.parse(id),error:{code:-32603,message:'Commander stopped during this call. Its result is not known: check the real effect before you repeat it, or repeat it with the same callId.'}}));waiting.clear();
    if(ending)process.exit(code??0);inner=null;say({event:'engine-ended',code});if(++deaths>5)process.exit(1);setTimeout(()=>{deaths=0;},60000).unref();const n=newest();change(n===failed?s.release:n);});
  return s;
}
let deaths=0,ending=false,number=0;
const own=(s,method,params)=>new Promise(ok=>{const id=`live-${++number}`,t=setTimeout(()=>{s.first.delete(id);ok(null);},20000);s.first.set(id,m=>{clearTimeout(t);ok(m);});s.c.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');});
const flush=()=>{while(held.length&&!switching&&inner)forward(held.shift());};
async function change(release){
  if(switching)return;switching=true;const old=inner;
  try{
    const s=start(release);
    // The new engine hears the same greeting as the old one. Only when it has answered does it take over.
    if(hello){const r=await own(s,'initialize',hello);if(!r?.result){s.c.kill();throw Error('the new version did not start');}if(ready)s.c.stdin.write(ready+'\n');}
    inner=s;good=release;if(old&&!old.over){old.c.stdin.end();setTimeout(()=>{if(!old.over)old.c.kill();},3000).unref();}
    if(hello&&ready){toClient('{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}');say({event:'changed-over',release});}
  }catch(e){failed=release;say({event:'stays-with-old-version',why:e.message});
    if(!old||old.over){switching=false;if(good&&good!==release)return change(good);process.exit(1);}}
  finally{switching=false;flush();}
}
/** Between two calls: is another version installed? */
function turn(){if(switching||waiting.size||!inner||ending)return;const r=newest();if(r!==inner.release&&r!==failed)change(r);}
function forward(line){
  if(switching||!inner){held.push(line);return;}
  let m=null;try{m=JSON.parse(line);}catch{/* the engine answers that */}
  if(m?.method==='initialize')hello=m.params;else if(m?.method==='notifications/initialized')ready=line;
  if(m&&m.method&&m.id!==undefined)waiting.set(JSON.stringify(m.id),m.method);
  inner.c.stdin.write(line+'\n');
}
inner=start(newest());good=inner.release;
createInterface({input:process.stdin,crlfDelay:Infinity}).on('line',line=>{if(line)forward(line);}).on('close',()=>{ending=true;inner?.c.stdin.end();setTimeout(()=>process.exit(0),5000).unref();});
for(const s of ['SIGTERM','SIGINT'])process.on(s,()=>{ending=true;inner?.c.kill(s);setTimeout(()=>process.exit(0),2000).unref();});
// The link changes at an update. Asking for it costs nothing worth mentioning.
setInterval(turn,3000).unref();
