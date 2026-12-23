/** Detached supervisor for noninteractive workers; no dependency on the MCP caller. */
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import os from 'node:os';
import {writeJson,readJson,ensureDir} from './util.mjs';

// Workers yield to the owner's own programs. How far they slow down on a busy computer is the owner's setting, not ours.
try{if(os.getPriority()<5)os.setPriority(5);}catch{/* a limit of the host */}
// Tells a parent that still listens: "." look again, "r" ready for another command. Nothing depends on it: the state is in the files.
const tell=mark=>{try{fs.writeSync(1,mark);}catch{/* nobody listens any more */}};
let signalCurrent=null;
for(const name of ['SIGTERM','SIGINT'])process.on(name,()=>signalCurrent?signalCurrent(name):process.exit(0));
/** Looks after one command until it ended. Then this process may take another one. */
const supervise=({dir,cwd,noInput=false,exec,env={}})=>new Promise(resolve=>{
const [execBin,...execArgs]=exec??[];
if(!path.isAbsolute(dir||'')||!path.isAbsolute(cwd||'')||!execBin)throw Error('invalid supervisor arguments');
const metaFile=path.join(dir,'meta.json'),outputFile=path.join(dir,'output.log');
const controlDir=ensureDir(path.join(dir,'control')),processing=ensureDir(path.join(dir,'processing')),ackDir=ensureDir(path.join(dir,'acks'));
const output=fs.openSync(outputFile,'a',0o600);
const meta={sessionId:path.basename(dir),helperPid:process.pid,state:'launching',startedAt:new Date().toISOString(),
  command:[execBin,...execArgs],cwd,outputFile,controlDir,ackDir,transport:'pipe-file-control',inputReady:false,...(noInput?{acceptsInput:false}:{})};
const child=spawn(execBin,execArgs,{cwd,env:{...process.env,...env},detached:true,stdio:[noInput?'ignore':'pipe','pipe','pipe']});
let terminal=false,controlBusy=false,spawnError,watcher=null,exitGraceTimer=null,childExited=false;
let exitCodeFromExit=null,exitSigFromExit=null;
function append(bytes){
  let offset=0;
  while(offset<bytes.length)offset+=fs.writeSync(output,bytes,offset,bytes.length-offset);
}
child.stdout.on('data',append);child.stderr.on('data',append);
child.stdin?.on('error',()=>{}); // A finished worker can close input before a queued control.
child.once('spawn',()=>{
  Object.assign(meta,{pid:child.pid,state:'running',inputReady:!noInput,...(noInput?{}:{inputReadyAt:new Date().toISOString()})});
  writeJson(metaFile,meta,0o600,{flush:false});tell('.');
});
child.once('error',error=>{spawnError=error.code||'SPAWN_FAILED';});
function signal(sig){
  if(!child.pid||terminal)return;
  try{process.kill(-child.pid,sig);}catch(e){if(e.code!=='ESRCH')throw e;}
}
signalCurrent=signal;

let controlPending=false;
async function controls(){
  if(terminal)return;
  if(controlBusy){controlPending=true;return;}
  controlBusy=true;
  try{
    do{
      controlPending=false;
      for(const name of fs.readdirSync(controlDir).filter(n=>n.endsWith('.json')).sort()){
        const claim=path.join(processing,name);
        try{fs.renameSync(path.join(controlDir,name),claim);}catch(e){if(e.code==='ENOENT')continue;throw e;}
        let response;
        try{
          const req=readJson(claim);
          if(req.action==='signal'){signal(Number(req.signal??15));response={ok:true};}
          else if(req.action==='status')response={ok:true,state:terminal?'terminal':'running',pid:child.pid};
          else if(req.action==='input'){
            if(terminal||!child.stdin||child.stdin.destroyed||child.stdin.writableEnded)throw Error('worker input closed');
            const start=fs.fstatSync(output).size;
            const bytes=Buffer.from(String(req.input??'')+(req.newline===false?'':'\n'));
            await new Promise((resolve,reject)=>child.stdin.write(bytes,e=>e?reject(e):resolve()));
            const requested=Math.max(0,Math.min(Number(req.waitMs)||0,15000));
            if(requested)await new Promise(resolve=>setTimeout(resolve,requested));
            const available=Math.max(0,fs.statSync(outputFile).size-start);
            const result=Buffer.alloc(Math.min(1048576,available));
            const fd=fs.openSync(outputFile,'r');
            let read;
            try{read=fs.readSync(fd,result,0,result.length,start+Math.max(0,available-result.length));}finally{fs.closeSync(fd);}
            response={ok:true,written:bytes.length,output:result.subarray(0,read).toString('utf8')};
          }else response={ok:false,error:'unknown action'};
        }catch(e){response={ok:false,error:e.message};}
        writeJson(path.join(ackDir,name),response);fs.unlinkSync(claim);
      }
    }while(controlPending&&!terminal);
  }finally{controlBusy=false;}
}
function triggerControls(){
  controls().catch(error=>{
    // A control failure cannot establish a terminal worker outcome.
    console.error('control observation failed: '+(error.code||error.name));
  });
}
// Event-driven control watching eliminates 40 Hz idle polling CPU burn.
// A low-frequency fallback timer guards against coalesced/missed FS events.
try{
  watcher=fs.watch(controlDir,{persistent:false},()=>{triggerControls();});
  watcher.on('error',()=>{});
}catch{watcher=null;}
const fallbackMs=watcher?2000:100;
const timer=setInterval(triggerControls,fallbackMs);
timer.unref();
triggerControls();

function finalize(code,sig){
  if(terminal)return;
  terminal=true;
  clearInterval(timer);
  if(exitGraceTimer){clearTimeout(exitGraceTimer);exitGraceTimer=null;}
  if(watcher){try{watcher.close();}catch{}watcher=null;}
  // Everything is written before the end is announced, so a client that connects again sees the whole log. Other processes see written data at once;
  // forcing it onto the disk would only help against a power failure and cost every command some 20 ms.
  try{fs.closeSync(output);}catch{}
  const exitCode=spawnError?127:code??-(os.constants.signals[sig]||1);
  writeJson(metaFile,{...meta,pid:child.pid??null,state:exitCode===0?'completed':'failed',exitCode,
    finishedAt:new Date().toISOString(),...(spawnError?{launchError:spawnError}:{})},0o600,{flush:false});
}

// If a detached grandchild inherits stdout/stderr, 'close' may never fire even
// after the direct child exits. Give stdio a 2s drain window, then finalize.
child.once('exit',(code,sig)=>{
  childExited=true;exitCodeFromExit=code;exitSigFromExit=sig;
  exitGraceTimer=setTimeout(()=>{
    if(terminal)return;
    try{child.stdout?.destroy();}catch{}
    try{child.stderr?.destroy();}catch{}
    try{child.stdin?.destroy();}catch{}
    finalize(exitCodeFromExit,exitSigFromExit);tell('.');
    process.exit(0);
  },2000);
  exitGraceTimer.unref();
});
child.once('close',(code,sig)=>{
  finalize(code,sig);signalCurrent=null;tell('r');resolve();
});
});
// Commands come as lines on standard input. This process starts before its first command is known, and may do one after the other while its parent
// lives. When the parent ends, a command that is running goes on, and then this process ends too.
let text='',parent=true,wake=null;const jobs=[];
process.stdin.setEncoding('utf8');
process.stdin.on('data',part=>{text+=part;let end;while((end=text.indexOf('\n'))>=0){jobs.push(JSON.parse(text.slice(0,end)));text=text.slice(end+1);}wake?.();});
for(const name of ['end','error'])process.stdin.on(name,()=>{parent=false;wake?.();});
for(;;){
  while(!jobs.length&&parent)await new Promise(ok=>{wake=ok;});
  if(!jobs.length)process.exit(0);
  await supervise(jobs.shift());
}
