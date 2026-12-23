import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { withStateTransaction, processOwner, ownerIsLive } from './state-lock.mjs';
import { ensureDir, readJson, writeJson, flushToDisk, randomId, isSafeId, run, sleep } from './util.mjs';

let preparedPython;
export function prepareProcessRuntime(){
  if(preparedPython)return preparedPython;
  try{
    // macOS /usr/bin/python3 is a developer-tools launcher. Re-entering it for
    // every worker repeats its environment discovery, especially with a fresh
    // HOME. Resolve the selected interpreter once, preserving virtualenv paths.
    const value=JSON.parse(execFileSync(process.env.NAVISH_PYTHON||'python3',
      ['-S','-c','import json,sys; print(json.dumps({"executable":sys.executable,"version":list(sys.version_info[:3])}))'],
      {encoding:'utf8',timeout:5000,maxBuffer:4096,stdio:['ignore','pipe','ignore']}));
    if(!path.isAbsolute(value.executable)||!Array.isArray(value.version)||value.version[0]!==3||value.version[1]<9)throw Error('unsupported Python');
    fs.accessSync(value.executable,fs.constants.X_OK);
    return preparedPython={available:true,executable:value.executable,version:value.version.join('.')};
  }catch{return preparedPython={available:false,reason:'Python 3.9 or newer is required for process workers'};}
}

/** Electron hosts (Claude Desktop extensions) report the app binary as execPath. */
export function plainNodeExecutable(execPath=process.execPath,versions=process.versions){
  if(versions?.electron)return false;
  return /^node(?:js)?(?:\d+(?:\.\d+)*)?(?:\.exe)?$/i.test(path.basename(String(execPath||'')));
}
let preparedNode;
export function prepareNodeRuntime(env=process.env){
  if(preparedNode)return preparedNode;
  const probe=candidate=>{
    try{
      // ELECTRON_RUN_AS_NODE keeps a misconfigured Electron binary from opening a window during the probe.
      const value=JSON.parse(execFileSync(candidate,['-p','JSON.stringify({version:process.versions.node,electron:!!process.versions.electron})'],
        {encoding:'utf8',timeout:5000,maxBuffer:4096,stdio:['ignore','pipe','ignore'],env:{...env,ELECTRON_RUN_AS_NODE:'1'}}));
      const [major,minor]=String(value.version).split('.').map(Number);
      if(value.electron||!(major>22||(major===22&&minor>=16)))return null;
      return {available:true,executable:candidate,version:value.version};
    }catch{return null}
  };
  if(env.NAVISH_NODE)return preparedNode=probe(env.NAVISH_NODE)||{available:false,reason:`NAVISH_NODE is not a usable Node.js 22.16+ executable: ${env.NAVISH_NODE}`};
  // Fast-path plain Node.js 22.16+ hosts without spawning a child probe process.
  if(plainNodeExecutable(process.execPath,process.versions)){
    const [major,minor]=String(process.versions.node||'').split('.').map(Number);
    if(major>22||(major===22&&minor>=16)){
      return preparedNode={available:true,executable:process.execPath,version:process.versions.node};
    }
  }
  const candidates=[];
  if(plainNodeExecutable(process.execPath))candidates.push(process.execPath);
  for(const dir of (env.PATH||'').split(path.delimiter).filter(Boolean))candidates.push(path.join(dir,'node'));
  candidates.push('/usr/local/bin/node','/opt/homebrew/bin/node','/usr/bin/node');
  for(const candidate of new Set(candidates)){
    try{fs.accessSync(candidate,fs.constants.X_OK)}catch{continue}
    const found=probe(candidate);if(found)return preparedNode=found;
  }
  return preparedNode={available:false,reason:'Node.js 22.16 or newer is required for pipe workers and search; set NAVISH_NODE when the host runtime is not a plain node executable'};
}

export const DEFAULT_BLOCKED_COMMANDS=Object.freeze(['mkfs','format','mount','umount','fdisk','dd','parted','diskpart','sudo','su','passwd','adduser','useradd','usermod','groupadd','chsh','visudo','shutdown','reboot','halt','poweroff','init','iptables','firewall','netsh','sfc','bcdedit','reg','net','sc','runas','cipher','takeown']);
export function effectiveBlockedCommands(config={}){return Array.isArray(config.blockedCommands)?config.blockedCommands.map(String):[...DEFAULT_BLOCKED_COMMANDS]}
const TRANSPARENT_WRAPPERS=new Set(['command','exec','nohup','time','env','builtin']);
/** Programs that need a terminal or typed input. Everything else runs on a plain pipe, without colour codes, pagers or an open stdin to hang on. */
const REPLS=new Set(['python','python3','ipython','node','bun','deno','irb','R','julia','sqlite3','psql','mysql','lldb','gdb','bash','zsh','sh','fish','ghci','swift','scala','lua','bc','ftp','sftp','telnet']);
const SCREEN=new Set(['vim','vi','nano','emacs','less','more','top','htop','btop','man','tmux','screen','watch','fzf','lazygit','tig','ssh-copy-id']);
export function needsTerminal(command){
  const text=String(command).trim();
  if(/\n|[;&|<>]/.test(text))return /\s-(?:it|ti)\s/.test(text)&&/\b(?:docker|podman|kubectl)\b/.test(text);
  const tokens=text.split(/\s+/).filter(Boolean);
  let i=0;while(i<tokens.length&&(/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])||TRANSPARENT_WRAPPERS.has(tokens[i])))i++;
  const name=path.basename(tokens[i]??''),args=tokens.slice(i+1);
  if(SCREEN.has(name))return !args.some(a=>['--version','--help','-l','-bn1','-b'].includes(a));
  if(/^python3?\.\d+$/.test(name)||REPLS.has(name))return !args.length||args.every(a=>/^-[iuqBSsE]+$/.test(a))||args.includes('-i')||(['sqlite3','psql','mysql'].includes(name)&&!args.some(a=>/^-(c|f|e|cmd|l|V)$|^--(command|file|execute|version|help|list)/.test(a))&&args.length<2);
  if(name==='ssh')return args.filter(a=>!a.startsWith('-')).length===1&&!args.some(a=>/^-(N|f|O|V|G|Q|o|L|R|D|p|i|J)/.test(a));
  return ['docker','podman','kubectl'].includes(name)&&args.some(a=>a==='-it'||a==='-ti');
}
/** Plain-text defaults for noninteractive commands. The user's own environment always wins. */
const PLAIN_ENV={PAGER:'cat',GIT_PAGER:'cat',MANPAGER:'cat',GIT_TERMINAL_PROMPT:'0',PYTHONUNBUFFERED:'1',NO_COLOR:'1',TERM:'dumb'};

/** Return the first blocked base command found in any shell segment, or null. */
export function blockedCommand(command,blocked){
  const set=new Set((blocked||[]).map(x=>String(x).toLowerCase()));
  if(!set.size)return null;
  for(const segment of String(command).split(/\r?\n|\|\||&&|;|\|/)){
    const tokens=segment.trim().split(/\s+/).filter(Boolean);
    let i=0;
    while(i<tokens.length&&(/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])||TRANSPARENT_WRAPPERS.has(tokens[i])))i++;
    const name=tokens[i];if(!name)continue;
    const base=path.basename(name.replace(/^['"]|['"]$/g,''));
    if(set.has(base.toLowerCase()))return base;
  }
  return null;
}

function sessionDir(P,id){
  if(!isSafeId(id))throw Object.assign(new Error('invalid session id'),{code:'INVALID_SESSION_ID',dispatched:false});
  return path.join(P.sessionsDir,id);
}
const pidCache=new Map();
const sessionListCache=new Map();
function pidMap(P){
  const key=path.resolve(P.sessionsDir);
  let m=pidCache.get(key);
  if(!m){m=new Map();pidCache.set(key,m);}
  return m;
}
function noteSessionPid(P,m){
  if(m&&m.pid!=null&&m.sessionId)pidMap(P).set(Number(m.pid),m.sessionId);
}
function noteSessionActivity(P,id){
  const cache=sessionListCache.get(path.resolve(P.sessionsDir));
  if(cache){cache.activeIds.add(id);cache.dirMtimeMs=-1;}
}
function meta(P,id){
  if(id==null)return null;
  const p=path.join(sessionDir(P,id),'meta.json');
  try{const m=readJson(p);noteSessionPid(P,m);return m;}catch(e){if(e.code==='ENOENT')return null;throw e;}
}
function alive(pid){try{process.kill(Number(pid),0);return true}catch{return false}}
function byPid(P,pid){
  if(pid==null||!fs.existsSync(P.sessionsDir))return null;
  const num=Number(pid);
  const cachedId=pidMap(P).get(num);
  if(cachedId){
    const m=meta(P,cachedId);
    if(m&&Number(m.pid)===num)return m;
    pidMap(P).delete(num);
  }
  for(const id of fs.readdirSync(P.sessionsDir)){const m=meta(P,id);if(m&&Number(m.pid)===num)return m}
  return null;
}
function integer(value, fallback, min, max, label){
  const n=value==null?fallback:Number(value);
  if(!Number.isSafeInteger(n)||n<min||n>max)throw Object.assign(new Error('invalid '+label),{code:'INVALID_PROCESS_ARGUMENT',dispatched:false});
  return n;
}
/** Read only the requested byte window, never materialize the whole log. */
export function readOutputWindow(file, offset=-65536, maxBytes=1048576){
  offset=integer(offset,-65536,-Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,'output offset');
  maxBytes=integer(maxBytes,1048576,1,4*1024*1024,'output byte limit');
  if(!file||!fs.existsSync(file))return {output:'',offset:0,nextOffset:0,totalBytes:0,truncated:false};
  const fd=fs.openSync(file,'r');
  try {
    const totalBytes=fs.fstatSync(fd).size;
    const start=offset<0?Math.max(0,totalBytes+offset):Math.min(offset,totalBytes);
    const buffer=Buffer.alloc(Math.min(maxBytes,totalBytes-start));
    let count=0;
    while(count<buffer.length){const n=fs.readSync(fd,buffer,count,buffer.length-count,start+count);if(n===0)break;count+=n;}
    // Never cut a character in half: a tail starts at the next whole one and a page ends at the last whole one.
    let from=0,to=count;
    if(offset<0&&start>0)while(from<Math.min(3,count)&&(buffer[from]&0xC0)===0x80)from++;
    if(start+count<totalBytes||count===buffer.length&&count===maxBytes){
      let k=count-1;while(k>from&&count-k<4&&(buffer[k]&0xC0)===0x80)k--;
      const lead=buffer[k],need=lead>=0xF0?4:lead>=0xE0?3:lead>=0xC0?2:1;
      if(k>from&&count-k<need)to=k;
    }
    return {output:buffer.subarray(from,to).toString('utf8'),offset:start+from,nextOffset:start+to,totalBytes,truncated:start>0||start+to<totalBytes};
  } finally {fs.closeSync(fd)}
}
function tailFile(file,offset=-65536,maxBytes=1048576){return readOutputWindow(file,offset,maxBytes).output}
function stable(x){if(Array.isArray(x))return '['+x.map(stable).join(',')+']';if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+stable(x[k])).join(',')+'}';return JSON.stringify(x)}
function launchError(code,sessionId,uncertain=false){return Object.assign(new Error(code),{code,sessionId,uncertain,dispatched:uncertain});}
/** A definite pre-dispatch failure: nothing started, so nothing can have late effects. */
function definiteError(code,sessionId,detail){return Object.assign(new Error(detail?`${code}: ${detail}`:code),{code,sessionId,uncertain:false,dispatched:false});}
/** A missing observation after a launch claim is uncertain, not permission to restart. */
export function inspectProcessSession(sessionId,P){
  const found=meta(P,sessionId);
  if(found)return sessionState(found,P);
  const file=path.join(sessionDir(P,sessionId),'launch.json');
  if(!fs.existsSync(file))return {sessionId,state:'unsubmitted',dispatched:false};
  const claim=readJson(file);
  return {sessionId,state:ownerIsLive(claim.owner)?'launching':'uncertain',dispatched:true,reason:'launch claimed; session metadata not yet observed'};
}
function sessionState(m,P){
  if(!m)return null;
  if(m.state==='running'&&!alive(m.pid)){
    // The PTY helper reaps the child, drains output, then commits its exit code.
    // Re-read after the liveness check to close the publication/exit race.
    const latest=P?meta(P,m.sessionId):null;
    if(latest&&latest.state!=='running')return latest;
    if(m.helperPid&&alive(m.helperPid))return {...(latest||m),phase:'finalizing',childAlive:false};
    return {...(latest||m),state:'unknown',reason:'worker and helper no longer live without a terminal record'};
  }
  return m;
}

async function fileRequest(st,req,timeout=5000){
  const id=randomId('ctl');
  ensureDir(st.controlDir);ensureDir(st.ackDir);
  const tmp=path.join(st.controlDir,`.tmp-${id}-${process.pid}`);
  const final=path.join(st.controlDir,`${id}.json`);
  const ack=path.join(st.ackDir,`${id}.json`);
  fs.writeFileSync(tmp,JSON.stringify({...req,requestId:id})+'\n',{mode:0o600});
  fs.renameSync(tmp,final);
  const deadline=Date.now()+timeout;
  let pollMs=5;
  while(Date.now()<deadline){
    if(fs.existsSync(ack)){
      const r=readJson(ack);
      try{fs.unlinkSync(ack)}catch{}
      if(r.ok===false)throw new Error(r.error||'session control failed');
      return r;
    }
    await sleep(Math.min(pollMs,Math.max(1,deadline-Date.now())));
    if(pollMs<25)pollMs=Math.min(25,pollMs*2);
  }
  throw new Error('session control timeout');
}

/** Wait, or go on at once when the supervisor of this session has news. */
const listeners=new Map();
const pause=(id,ms)=>new Promise(resolve=>{const set=listeners.get(id)??new Set(),done=()=>{clearTimeout(timer);set.delete(done);if(!set.size)listeners.delete(id);resolve();},timer=setTimeout(done,ms);listeners.set(id,set);set.add(done);});
const news=id=>{for(const f of [...listeners.get(id)??[]])f();};
/**
 * Every running command has a supervisor of its own, a small process that outlives this one. Starting one takes some 45 ms, so a supervisor whose
 * command has ended stays for the next one: three at most, for 30 seconds. Without a command it ends by itself when this process ends.
 */
const SUPERVISOR=path.join(path.dirname(fileURLToPath(import.meta.url)),'pipe-session-helper.mjs'),IDLE_MAX=3,IDLE_MS=30000;
const idle=[];
const stillThere=c=>c.exitCode===null&&c.signalCode===null;
function rest(child){
  const entry={child,timer:null},leave=()=>{const k=idle.indexOf(entry);if(k>=0)idle.splice(k,1);clearTimeout(entry.timer);};
  if(idle.length>=IDLE_MAX||!stillThere(child)||++child.done>=500){child.stdin.end();return;}
  entry.timer=setTimeout(()=>{leave();child.stdin.end();},IDLE_MS);entry.timer.unref();idle.push(entry);
}
function takeSupervisor(node){
  while(idle.length){const {child,timer}=idle.pop();clearTimeout(timer);if(stillThere(child))return child;}
  const child=spawn(node.executable,[SUPERVISOR],{detached:true,stdio:['pipe','pipe','ignore'],env:{...PLAIN_ENV,...process.env}});child.done=0;
  child.started=new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});child.started.catch(()=>{});
  child.stdin.on('error',()=>{});child.stdout.on('error',()=>{});child.unref();child.stdin.unref?.();child.stdout.unref?.();
  child.stdout.on('data',marks=>{news(child.session);if(marks.includes('r'))rest(child);});return child;
}
async function giveJob(child,job,sessionId){
  await child.started;if(!stillThere(child))throw Object.assign(Error('the supervisor ended early'),{code:'SUPERVISOR_ENDED'});
  child.session=sessionId;
  await new Promise((resolve,reject)=>child.stdin.write(JSON.stringify(job)+'\n',e=>e?reject(Object.assign(e,{jobSent:true})):resolve()));
}
export async function startProcessTool(args,P,settled){
  const sessionId=args.sessionId??randomId('session'),dir=sessionDir(P,sessionId);
  const command=String(args.command??'');if(!command)throw launchError('PROCESS_COMMAND_REQUIRED',sessionId);
  const wait=integer(args.timeout_ms??args.timeoutMs,300,0,30000,'initial wait');
  const shell=args.shell||args.defaultShell||process.env.SHELL||'/bin/bash';
  const cwd=path.resolve(args.cwd||process.cwd());
  if(!fs.statSync(cwd).isDirectory())throw launchError('PROCESS_CWD_NOT_DIRECTORY',sessionId);
  if(args.env!=null&&(typeof args.env!=='object'||Array.isArray(args.env)))throw launchError('INVALID_PROCESS_ENV',sessionId);
  const env=Object.fromEntries(Object.entries(args.env||{}).map(([k,v])=>[k,String(v)]));
  if(!['pty','pipe','auto',undefined].includes(args.transport))throw launchError('INVALID_PROCESS_TRANSPORT',sessionId);
  const auto=args.transport==='auto',transport=auto?(needsTerminal(command)?'pty':'pipe'):args.transport??'pty';
  const blocked=blockedCommand(command,args.blockedCommands);
  if(blocked)throw definiteError('COMMAND_BLOCKED',sessionId,`${blocked} is in blockedCommands; no process was started`);
  const python=transport==='pty'?prepareProcessRuntime():null;
  if(python&&!python.available)throw definiteError('PROCESS_PYTHON_UNAVAILABLE',sessionId,python.reason);
  const node=transport==='pipe'?prepareNodeRuntime():null;
  if(node&&!node.available)throw definiteError('PROCESS_NODE_UNAVAILABLE',sessionId,node.reason);
  // Keep existing PTY fingerprints identical across upgrades.
  const fingerprint=extra=>crypto.createHash('sha256').update(stable({command,shell,cwd,env,...extra})).digest('hex');
  const specHash=fingerprint(auto?{transport:'auto'}:transport==='pipe'?{transport}:{});
  // An 'auto' request repeats the same intent as an earlier request that named no transport.
  const sameSpec=auto?new Set([specHash,fingerprint({})]):new Set([specHash]);
  const claimFile=path.join(dir,'launch.json');
  // Persist the identity BEFORE crossing the process-launch boundary. Even a
  // coordinator crash between spawn and metadata publication cannot permit replay.
  const claimed=withStateTransaction(P,()=>{
    ensureDir(dir);
    if(fs.existsSync(claimFile)){
      const existing=readJson(claimFile);
      if(!sameSpec.has(existing.specHash))throw launchError('PROCESS_SESSION_CONFLICT',sessionId);
      return false;
    }
    if(fs.existsSync(path.join(dir,'meta.json')))throw launchError('LEGACY_SESSION_ID_RESERVED',sessionId);
    writeJson(claimFile,{version:1,sessionId,specHash,owner:processOwner(),claimedAt:new Date().toISOString()},0o600,{flush:false});
    return true;
  });
  // The supervisor starts while the claims are being stored. It gets its command only after both, that of the call and that of the session, are on the disk.
  const supervisor=claimed&&transport==='pipe'?takeSupervisor(node):null;
  try{await Promise.all([settled,claimed&&flushToDisk(claimFile,dir,path.dirname(dir))]);}
  catch(e){supervisor?.kill();if(claimed)fs.rmSync(dir,{recursive:true,force:true});throw definiteError('CLAIM_NOT_STORED',sessionId,`the claim could not be stored (${e.code??e.message}); no process was started`);}
  if(claimed){
    if(transport==='pipe'){
      const exec=Array.isArray(args._directExec)&&args._directExec.length?args._directExec:[shell,'-lc',command];
      try{await giveJob(supervisor,{dir,cwd,noInput:auto&&!args._directExec?.length,exec,env},sessionId);}
      catch(error){
        // No process exists after a failed start. Releasing the claim lets a corrected launch reuse the same session identity.
        if(error.jobSent)throw launchError('PROCESS_LAUNCH_OUTCOME_UNCERTAIN',sessionId,true);
        withStateTransaction(P,()=>{if(!fs.existsSync(path.join(dir,'meta.json')))fs.rmSync(dir,{recursive:true,force:true});});
        throw definiteError('PROCESS_LAUNCH_FAILED',sessionId,error.code||error.message);
      }
    }else{
    const helper=path.join(path.dirname(fileURLToPath(import.meta.url)),'session-helper.py');
    // The helper uses only the standard library; skip unrelated site startup hooks.
    // Await this owned launcher asynchronously so independent batch launches can
    // progress concurrently. The durable claim above still precedes dispatch.
    await new Promise((resolve,reject)=>{
      let settled=false,timer;
      const child=spawn(python.executable,['-S',helper,'--daemonize','--state-dir',dir,'--cwd',cwd,'--',shell,'-lc',command],{
        stdio:'ignore',env:{...process.env,...env}
      });
      const finish=ok=>{if(settled)return;settled=true;clearTimeout(timer);ok?resolve():reject(launchError('PROCESS_LAUNCH_OUTCOME_UNCERTAIN',sessionId,true));};
      child.once('error',()=>finish(false));
      child.once('close',code=>finish(code===0));
      timer=setTimeout(()=>{
        // Stop only this launcher. Its daemon/worker may already exist, so the
        // persistent session remains uncertain and must never be relaunched.
        child.kill('SIGTERM');finish(false);
      },5000);
    });
    }
  }
  if(claimed)noteSessionActivity(P,sessionId);
  let latest=null;
  const metaDeadline=Date.now()+3000;
  let metaPoll=2;
  while(Date.now()<metaDeadline){
    latest=meta(P,sessionId);
    if(latest)break;
    await pause(sessionId,Math.min(metaPoll,Math.max(1,metaDeadline-Date.now())));
    if(metaPoll<20)metaPoll=Math.min(20,metaPoll*2);
  }
  if(!latest)throw launchError('PROCESS_LAUNCH_OUTCOME_UNCERTAIN',sessionId,true);
  const deadline=Date.now()+wait;
  let waitPoll=5;
  while(Date.now()<deadline){
    latest=sessionState(meta(P,sessionId)||latest,P);
    if(latest.state!=='running')break;
    await pause(sessionId,Math.min(waitPoll,Math.max(1,deadline-Date.now())));
    if(waitPoll<25)waitPoll=Math.min(25,waitPoll*2);
  }
  latest=sessionState(meta(P,sessionId)||latest,P);
  const show=integer(args.maxBytes,65536,1,1048576,'output byte limit');
  return {...latest,...readOutputWindow(latest.outputFile,-show),reused:!claimed};
}

export function readProcessOutputTool(args,P){
  const m=byPid(P,args.pid)||meta(P,args.sessionId);if(!m)throw new Error('session not found');
  const st=sessionState(m,P);return {...st,...readOutputWindow(st.outputFile,args.offset??-65536,args.maxBytes??1048576)};
}
/**
 * A search pattern from an agent. It runs apart from the server and for one second at most: a pattern like (a+)+$ can need hours for one line,
 * and nobody else would get an answer in that time. lines gives the numbers of the lines that match.
 */
function expression(value,label){
  if(value==null)return null;
  const inline=/^\(\?([ims]+)\)/.exec(value),room=vm.createContext(Object.assign(Object.create(null),{source:inline?value.slice(inline[0].length):value,flags:inline?.[1]??'',texts:[]}));
  const run=code=>{try{return vm.runInContext(code,room,{timeout:1000});}catch(e){
    throw Object.assign(new Error(e.code==='ERR_SCRIPT_EXECUTION_TIMEOUT'?`the ${label} takes too long; make it simpler`:`invalid ${label}: ${e.message}`),{code:'INVALID_PROCESS_ARGUMENT',dispatched:false});}};
  run('re=new RegExp(source,flags)');
  return {test:text=>{room.texts=[text];return run('re.test(texts[0])');},lines:texts=>{room.texts=texts;return new Set(JSON.parse(run('{const hits=[];for(let i=0;i<texts.length;i++)if(re.test(texts[i]))hits.push(i);JSON.stringify(hits)}')));}};
}
/**
 * Wait inside this call in place of many polls. until 'output' (the default here) returns at the first new output,
 * 'exit' waits for the end, and pattern returns as soon as the output since offset matches.
 * filter returns only matching lines, so a long log costs a few lines of reading.
 */
export async function readProcessOutputWithWait(args,P){
  const wait=integer(args.wait_ms,0,0,240000,'output wait'),began=Date.now();
  const until=args.until??'output';if(!['output','exit'].includes(until))throw new Error('until must be exit or output');
  const pattern=expression(args.pattern,'pattern'),filter=expression(args.filter,'filter');
  const deadline=Date.now()+wait;
  let pollMs=10,seen=-1,matched=false;
  for(;;){
    const result=readProcessOutputTool(args,P);
    if(pattern&&result.totalBytes!==seen){
      seen=result.totalBytes;
      matched=pattern.test(readOutputWindow(result.outputFile,args.offset??-65536,1048576).output);
    }
    // A full page is waiting to be read, or the wanted text is there: more waiting would only cost time.
    // Somebody who reads the end and waits for the end of the program wants the last page, not the first full one.
    const full=!(until==='exit'&&args.offset<0)&&result.nextOffset-result.offset>=(args.maxBytes??1048576)-3;
    const enough=pattern?matched:full||until==='output'&&result.output.length>0;
    if(!wait||enough||result.state!=='running'||Date.now()>=deadline){
      if(filter){
        const page=readOutputWindow(result.outputFile,args.offset??-1048576,1048576),lines=page.output.split(/\r?\n/);
        const max=args.maxBytes??1048576,kept=[];let bytes=0,matches=0;
        const hits=filter.lines(lines);for(const [k,line] of lines.entries())if(hits.has(k)){matches++;const n=Buffer.byteLength(line)+1;if(bytes+n<=max){kept.push(line);bytes+=n;}}
        Object.assign(result,page,{output:kept.join('\n'),filter:args.filter,matches});
      }
      return pattern?{...result,matched}:result;
    }
    await pause(result.sessionId,Math.min(pollMs,Math.max(1,deadline-Date.now())));
    const slow=Date.now()-began>10000?250:50;if(pollMs<slow)pollMs=Math.min(slow,pollMs*2);
  }
}

async function waitInputReady(P,st,maxWait=2500){
  const deadline=Date.now()+maxWait;
  let latest=st;
  while(Date.now()<deadline){
    latest=meta(P,st.sessionId)||latest;
    if(latest.state!=='running'||latest.inputReady===true)return latest;
    await sleep(25);
  }
  return meta(P,st.sessionId)||latest;
}

export async function interactProcessTool(args,P){
  const m=byPid(P,args.pid)||meta(P,args.sessionId);if(!m)throw new Error('session not found');
  let st=sessionState(m,P);if(st.state!=='running')return {...st,output:tailFile(st.outputFile)};
  if(st.acceptsInput===false)throw definiteError('PROCESS_HAS_NO_INPUT',st.sessionId,'it was started without a terminal. Start it again under a new sessionId with transport "pty" to type into it');
  st=sessionState(await waitInputReady(P,st),P);
  if(st.state!=='running')return {...st,output:tailFile(st.outputFile)};
  if(st.inputReady!==true)throw new Error('session input readiness timeout');
  const timeout=Math.max(500,Math.min(Number(args.timeout_ms||5000),15000));
  const requested=Math.max(0,Math.min(Number(args.wait_ms??args.waitMs??1000),15000));
  const grace=requested>0?1000:0;
  const controlTimeout=Math.min(20000,Math.max(timeout,requested+grace+1000));
  const response=await fileRequest(st,{
    action:'input',
    input:String(args.input??''),
    newline:args.newline!==false,
    waitMs:requested,
    graceMs:grace
  },controlTimeout);
  const latest=sessionState(meta(P,st.sessionId)||st,P);
  return {ok:response.ok,sessionId:st.sessionId,pid:st.pid,output:String(response.output??''),state:latest.state};
}

export async function terminateProcessTool(args,P){
  const m=byPid(P,args.pid)||meta(P,args.sessionId);if(!m)throw new Error('session not found');
  const st=sessionState(m,P);if(st.state==='running'){
    try{await fileRequest(st,{action:'signal',signal:Number(args.signal||15)},2000)}
    catch{
      // A stale PID can belong to an unrelated process after helper loss. Only
      // the original supervisor may signal its owned worker/process group.
      throw Object.assign(new Error('process termination acknowledgement not observed'),{code:'PROCESS_TERMINATION_UNCERTAIN',uncertain:true,dispatched:true});
    }
  }
  const deadline=Date.now()+2000;let latest=st;
  while(Date.now()<deadline){latest=sessionState(meta(P,st.sessionId)||latest,P);if(latest.state!=='running')break;await sleep(50)}
  return {pid:st.pid,sessionId:st.sessionId,terminated:['completed','failed'].includes(latest.state),state:latest.state};
}

/** Newest sessions first; cached directory index avoids O(N) stat storms on large session stores. */
export function listSessionsTool(args,P){
  const root=path.resolve(P.sessionsDir);
  let dirStat;
  try{dirStat=fs.statSync(root);}catch(e){if(e.code==='ENOENT')return {sessions:[],total:0};throw e;}
  const limit=integer(args?.limit,50,1,1000,'session list limit');
  let cache=sessionListCache.get(root);
  let dirty=false;
  if(!cache){
    const known=new Map();
    for(const id of fs.readdirSync(root)){
      try{known.set(id,fs.statSync(path.join(root,id)).mtimeMs);}catch{}
    }
    const sorted=Array.from(known,([id,mtime])=>({id,mtime})).sort((a,b)=>b.mtime-a.mtime);
    cache={dirMtimeMs:dirStat.mtimeMs,known,sorted,activeIds:new Set()};
    sessionListCache.set(root,cache);
  }else if(cache.dirMtimeMs!==dirStat.mtimeMs){
    const current=new Set(fs.readdirSync(root));
    for(const id of cache.known.keys()){if(!current.has(id)){cache.known.delete(id);cache.activeIds.delete(id);dirty=true;}}
    for(const id of current){
      if(!cache.known.has(id)){
        try{cache.known.set(id,fs.statSync(path.join(root,id)).mtimeMs);dirty=true;}catch{}
      }
    }
    for(const id of cache.activeIds){
      if(!current.has(id))continue;
      try{
        const mtime=fs.statSync(path.join(root,id)).mtimeMs;
        if(cache.known.get(id)!==mtime){cache.known.set(id,mtime);dirty=true;}
      }catch{}
    }
    cache.dirMtimeMs=dirStat.mtimeMs;
    if(dirty)cache.sorted=Array.from(cache.known,([id,mtime])=>({id,mtime})).sort((a,b)=>b.mtime-a.mtime);
  }else if(cache.activeIds.size){
    for(const id of cache.activeIds){
      try{
        const mtime=fs.statSync(path.join(root,id)).mtimeMs;
        if(cache.known.get(id)!==mtime){cache.known.set(id,mtime);dirty=true;}
      }catch{}
    }
    if(dirty)cache.sorted=Array.from(cache.known,([id,mtime])=>({id,mtime})).sort((a,b)=>b.mtime-a.mtime);
  }
  const sessions=[];
  for(const entry of cache.sorted){
    if(sessions.length>=limit)break;
    const s=sessionState(meta(P,entry.id),P);
    if(!s)continue;
    if(s.state==='running'||s.state==='launching')cache.activeIds.add(entry.id);
    else cache.activeIds.delete(entry.id);
    sessions.push(s);
  }
  return {sessions,total:cache.sorted.length};
}
/** Safely archive or prune old terminal sessions. Never touches active, launching, uncertain, or metadata-less dirs. */
export function compactCompletedSessions(P,{maxAgeMs=7*86400*1000,keepNewest=200,archive=true,dryRun=false}={}){
  const root=path.resolve(P.sessionsDir);
  if(!fs.existsSync(root))return {scanned:0,eligible:0,compacted:0,skippedActiveOrUncertain:0,dryRun};
  const now=Date.now(),cutoff=now-Math.max(0,Number(maxAgeMs)||0);
  const entries=[];
  for(const id of fs.readdirSync(root)){
    try{entries.push({id,dir:path.join(root,id),mtime:fs.statSync(path.join(root,id)).mtimeMs});}catch{}
  }
  entries.sort((a,b)=>b.mtime-a.mtime);
  let eligible=0,compacted=0,skippedActiveOrUncertain=0;
  const archiveDir=archive?path.join(P.stateRoot,'sessions-archive'):null;
  if(archiveDir&&!dryRun)ensureDir(archiveDir);
  for(let i=Math.max(0,Number(keepNewest)||0);i<entries.length;i++){
    const e=entries[i];
    if(e.mtime>cutoff)continue;
    const m=meta(P,e.id);
    if(!m||!['completed','failed'].includes(m.state)||(m.pid&&alive(m.pid))||(m.helperPid&&alive(m.helperPid))){
      skippedActiveOrUncertain++;continue;
    }
    eligible++;
    if(!dryRun){
      if(archiveDir)fs.renameSync(e.dir,path.join(archiveDir,e.id));
      else fs.rmSync(e.dir,{recursive:true,force:true});
      compacted++;
    }
  }
  if(!dryRun&&compacted>0)sessionListCache.delete(root);
  return {scanned:entries.length,eligible,compacted,skippedActiveOrUncertain,dryRun};
}
export function listProcessesTool(){const r=run('ps',['-axo','pid=,ppid=,%cpu=,%mem=,comm='],{maxBuffer:4*1024*1024});return {exitCode:r.code,output:r.stdout,error:r.stderr||r.error}}
export function killProcessTool(args){const pid=Number(args.pid);if(!Number.isInteger(pid)||pid<=0)throw new Error('invalid pid');process.kill(pid,Number(args.signal||15));return {pid,signal:Number(args.signal||15)}}
