#!/usr/bin/env node
/**
 * Replace the running connector by this checkout, and go back by itself if the new one does not connect.
 *   node connector/update-agent.mjs [agent.json]
 * The change-over runs as its own short LaunchAgent, because stopping the connector also stops everything it started that
 * depends on it, such as the command that asked for this update. Commands that are already running are separate and go on.
 */
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';

const label=process.env.NAVISH_CONNECTOR_LABEL||'io.navish.commander.personal-connector',home=os.homedir();
const base=path.join(home,'.local/share/navish-chatgpt-connector'),agents=path.join(home,'Library/LaunchAgents'),plistPath=path.join(agents,label+'.plist');
const wait=Number(process.env.NAVISH_CONNECT_WAIT_MS)||90000;
const xml=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const strings=o=>Object.entries(o).map(([k,v])=>`<key>${xml(k)}</key><string>${xml(v)}</string>`).join('');
const sh=(cmd,args)=>spawnSync(cmd,args,{encoding:'utf8'});

/** The PATH that commands get. Keep the owner's order; drop repeats, missing folders and folders of one app session. */
export function cleanPath(value,exists=fs.existsSync){
  return [...new Set(String(value??'').split(':').filter(Boolean))].filter(p=>!/local-agent-mode-sessions|\/plugins\/cache\//.test(p)&&exists(p)).join(':');
}
export function agentPlist({node,release,configPath,stateDir,PATH}){
  return `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array>${[node,path.join(release,'connector/agent.mjs'),configPath].map(v=>'<string>'+xml(v)+'</string>').join('')}</array><key>ProcessType</key><string>Interactive</string><key>LegacyTimers</key><true/><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>30</integer><key>WorkingDirectory</key><string>${xml(release)}</string><key>EnvironmentVariables</key><dict>${strings({HOME:home,PATH})}</dict><key>StandardOutPath</key><string>${xml(path.join(stateDir,'stdout.log'))}</string><key>StandardErrorPath</key><string>${xml(path.join(stateDir,'stderr.log'))}</string></dict></plist>`;
}
const loaded=domain=>sh('launchctl',['print',domain+'/'+label]).status===0;
async function restart(domain){
  sh('launchctl',['bootout',domain+'/'+label]);
  for(let i=0;i<300&&loaded(domain);i++)await sleep(100);
  for(let i=0;i<10;i++){if(sh('launchctl',['bootstrap',domain,plistPath]).status===0)return true;await sleep(500);}
  return false;
}
/** Wait for a moment in which no chat has a command running. Calls that hang are not waited for longer than some minutes. */
export async function quiet(dir,ms=300000,still=1500){
  const busy=()=>{try{return fs.readdirSync(dir).filter(f=>{try{return Date.now()-fs.statSync(path.join(dir,f)).mtimeMs<ms;}catch{return false;}}).length;}catch{return 0;}};
  for(let since=Date.now(),end=Date.now()+ms;Date.now()<end;await sleep(200)){if(busy())since=Date.now();else if(Date.now()-since>=still)return true;}return false;
}
/** What every local client starts. It always leads to the installed version. */
export function writeCommands({bin=path.join(home,'.local/bin'),node=process.execPath}={}){
  fs.mkdirSync(bin,{recursive:true});const put=(name,text)=>{const f=path.join(bin,name);if(fs.existsSync(f)&&fs.readFileSync(f,'utf8')===text)return;fs.writeFileSync(f+'.new',text,{mode:0o755});fs.renameSync(f+'.new',f);};
  put('navish-mcp',`#!/bin/sh
# Navish Commander for MCP clients on this computer. It follows every update by itself, also in the middle of a session.
C="$HOME/.local/share/navish-chatgpt-connector/current/src"; [ -f "$C/live.mjs" ] && exec ${node} "$C/live.mjs" "$@"; exec ${node} "$C/server.mjs" "$@"
`);
  put('navish-update',`#!/bin/sh
# Install the newest version from the main branch now, and not only at the next check.
exec ${node} "$HOME/.local/share/navish-chatgpt-connector/current/connector/auto-update.mjs" --now "$@"
`);
}
/** The extension in the Claude desktop app is only a door to the installed version. Its own files change only when the door itself does. */
export function writeExtension(root,dir=path.join(home,'Library/Application Support/Claude/Claude Extensions/local.mcpb.kumarnavish.navish-commander')){
  if(!fs.existsSync(dir)||!fs.existsSync(path.join(root,'manifest.json')))return false;
  for(const n of ['src','runtime','skills','docs','README.md','manifest.json','package.json','package-lock.json','plugin.json'])if(fs.existsSync(path.join(root,n)))fs.cpSync(path.join(root,n),path.join(dir,n),{recursive:true});return true;
}
/**
 * The libraries of the installed version, once for all releases that need the same ones. Copying everything for every release took more
 * than ten minutes on a busy computer, and most of it were tools that only publish and test.
 */
export function libraries(root,dir=path.join(base,'libraries')){
  const all=Object.entries(JSON.parse(fs.readFileSync(path.join(root,'package-lock.json'))).packages).filter(([k,v])=>k&&!v.dev),needed=all.map(([k,v])=>k+'@'+v.version).sort();
  const store=path.join(dir,crypto.createHash('sha256').update(JSON.stringify([needed,process.platform,process.arch])).digest('hex').slice(0,16),'node_modules');
  if(!fs.existsSync(store)){
    const temp=path.dirname(store)+'.new-'+process.pid;
    // A package brings what lies inside it. A package for another system is in the list, but not on this disk.
    for(const [k] of all)if(!k.includes('/node_modules/')&&fs.existsSync(path.join(root,k))){fs.mkdirSync(path.dirname(path.join(temp,k)),{recursive:true,mode:0o700});fs.cpSync(fs.realpathSync(path.join(root,k)),path.join(temp,k),{recursive:true,mode:fs.constants.COPYFILE_FICLONE});}
    fs.rmSync(path.dirname(store),{recursive:true,force:true});fs.renameSync(temp,path.dirname(store));
  }
  for(const name of Object.keys(JSON.parse(fs.readFileSync(path.join(root,'package.json'))).dependencies))if(!fs.existsSync(path.join(store,name,'package.json')))throw Error('A library is missing: '+name);
  return store;
}
const UPDATES='io.navish.commander.updates';
/** Looks for a new version every five minutes. An update that runs inside this job does not restart it. */
export function installUpdates({node=process.execPath,PATH}){
  const file=path.join(agents,UPDATES+'.plist'),domain='gui/'+process.getuid(),log=path.join(base,'auto-update.log');
  const text=`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${UPDATES}</string><key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(path.join(base,'current/connector/auto-update.mjs'))}</string></array><key>StartInterval</key><integer>300</integer><key>ProcessType</key><string>Standard</string><key>Nice</key><integer>10</integer><key>EnvironmentVariables</key><dict>${strings({HOME:home,PATH})}</dict><key>StandardOutPath</key><string>${xml(log)}</string><key>StandardErrorPath</key><string>${xml(log)}</string></dict></plist>`;
  const same=fs.existsSync(file)&&fs.readFileSync(file,'utf8')===text,on=sh('launchctl',['print',domain+'/'+UPDATES]).status===0;if(same&&on)return;
  fs.writeFileSync(file,text,{mode:0o600});if(process.env.NAVISH_UPDATER)return;sh('launchctl',['bootout',domain+'/'+UPDATES]);sh('launchctl',['bootstrap',domain,file]);
}
/** 'ok', 'broken' when the relay itself answers with an error, or 'unreachable', for example because this computer is offline. */
export async function relayState(origin,{tries=3,pause=1000}={}){
  let state='unreachable';
  for(let i=0;i<tries;i++){if(i)await sleep(pause);try{const r=await fetch(origin+'/health',{cache:'no-store',signal:AbortSignal.timeout(10000)});if(r.ok)return 'ok';if(r.status>=500)state='broken';}catch{}}
  return state;
}
/** The agent logs channel-ready only after the relay has accepted it. */
async function connected(log,from,ms,word='"channel-ready"'){
  for(const end=Date.now()+ms;Date.now()<end;await sleep(250)){
    let size=0;try{size=fs.statSync(log).size;}catch{continue;}
    const start=size<from?0:from,fd=fs.openSync(log,'r'),b=Buffer.alloc(size-start);
    try{fs.readSync(fd,b,0,b.length,start);}finally{fs.closeSync(fd);}
    if(b.includes(word))return true;
  }
  return false;
}
async function changeOver(planFile){
  const plan=JSON.parse(fs.readFileSync(planFile,'utf8')),domain='gui/'+process.getuid(),log=path.join(plan.stateDir,'stderr.log');
  const old={config:fs.readFileSync(plan.configPath),plist:fs.existsSync(plistPath)?fs.readFileSync(plistPath):null};
  await sleep(3000); // let the answer of the command that started this leave the computer
  if(plan.active)await quiet(plan.active);
  const put=(config,plist)=>{fs.writeFileSync(plan.configPath,config,{mode:0o600});fs.writeFileSync(plistPath,plist,{mode:0o600});};
  const size=()=>{try{return fs.statSync(log).size;}catch{return 0;}};
  let from=size(),t=Date.now();
  put(JSON.stringify({...JSON.parse(old.config),server:path.join(plan.release,'src/server.mjs')},null,2),plan.plist);
  let ok=await restart(domain)&&await connected(log,from,plan.broken?Math.min(wait,15000):wait),relay;
  // When the relay is down, the old version could not connect either. The new one stays if it works on this computer, and connects later.
  if(!ok&&plan.channelOrigin&&(relay=await relayState(plan.channelOrigin))!=='ok')ok=await connected(log,from,1000,'"local-server-ready"');
  let state=ok?'updated':'rolled-back';
  if(ok){
    const link=path.join(base,'current'),tmp=link+'.new';fs.rmSync(tmp,{force:true});fs.symlinkSync(plan.release,tmp);fs.renameSync(tmp,link);
    fs.writeFileSync(path.join(base,'installation.json'),JSON.stringify({installedAt:new Date().toISOString(),...plan.manifest,previousRelease:plan.previousRelease},null,2),{mode:0o600});
  }else if(old.plist){from=size();put(old.config,old.plist);if(!(await restart(domain)&&await connected(log,from,wait)))state='rolled-back-but-not-connected';}
  fs.writeFileSync(path.join(base,'last-update.json'),JSON.stringify({state,...(relay?{relay}:{}),...(plan.hosted?{hosted:plan.hosted}:{}),at:new Date().toISOString(),seconds:Math.round((Date.now()-t)/100)/10,release:plan.release,previousRelease:plan.previousRelease},null,2),{mode:0o600});
  if(ok&&plan.root)try{
    // Which commit is installed, also when somebody ran this by hand. The automatic update starts from there.
    const file=path.join(base,'auto-update.json'),commit=sh('git',['-C',plan.root,'rev-parse','HEAD']);let was={};try{was=JSON.parse(fs.readFileSync(file,'utf8'));}catch{}
    if(commit.status===0)fs.writeFileSync(file,JSON.stringify({installed:commit.stdout.trim(),version:JSON.parse(fs.readFileSync(path.join(plan.root,'package.json'),'utf8')).version,...(was.libraries?{libraries:was.libraries}:{}),at:new Date().toISOString()},null,2));
    writeCommands();writeExtension(plan.root);installUpdates({PATH:plan.PATH});}catch(e){console.error(JSON.stringify({event:'local-clients',code:e.message}));}
  // The helper for computer use starts again on demand, from the new release.
  if(ok&&plan.computer)sh('launchctl',['kill','SIGTERM',domain+'/'+plan.computer]);
  sh('launchctl',['bootout',domain+'/'+plan.job]);
}
async function main(){
  if(process.argv[2]==='--change-over')return changeOver(process.argv[3]);
  if(process.platform!=='darwin')throw Error('This updater manages the macOS LaunchAgent only');
  const {connectorDigest}=await import('./source-digest.mjs');
  const configPath=path.resolve(process.argv[2]||path.join(home,'.config/navish-chatgpt-connector/agent.json')),config=JSON.parse(fs.readFileSync(configPath));
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),sources=['src','runtime/app','connector','package.json','package-lock.json'];
  const h=crypto.createHash('sha256');
  const hash=p=>{if(fs.statSync(p).isDirectory())for(const n of fs.readdirSync(p).sort())hash(path.join(p,n));else h.update(path.relative(root,p)).update(fs.readFileSync(p));};
  for(const n of sources)hash(path.join(root,n));
  if(!fs.existsSync(path.join(root,'node_modules/@modelcontextprotocol/sdk/package.json')))throw Error('Run npm ci --ignore-scripts first');
  const sourceSha256=h.digest('hex'),release=path.join(base,'releases',sourceSha256.slice(0,16));
  if(!fs.existsSync(release)){
    const temp=release+'.new-'+process.pid;fs.mkdirSync(temp,{recursive:true,mode:0o700});
    for(const n of sources){fs.mkdirSync(path.dirname(path.join(temp,n)),{recursive:true});fs.cpSync(fs.realpathSync(path.join(root,n)),path.join(temp,n),{recursive:true,mode:fs.constants.COPYFILE_FICLONE});}
    fs.symlinkSync(libraries(root),path.join(temp,'node_modules'));
    fs.renameSync(temp,release);
  }
  // Start the new server once against throwaway state before touching anything that works.
  const probeDir=fs.mkdtempSync(path.join(os.tmpdir(),'navish-probe-'));
  const probe=spawnSync(process.execPath,[path.join(release,'src/server.mjs')],{encoding:'utf8',timeout:60000,env:{...process.env,NAVISH_CONFIG_DIR:probeDir+'/c',NAVISH_STATE_DIR:probeDir+'/s',NAVISH_DATA_DIR:probeDir+'/d'},
    input:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'probe',version:'1'}}})+'\n'});
  fs.rmSync(probeDir,{recursive:true,force:true});
  if(!/"serverInfo"/.test(probe.stdout))throw Error('The new server does not start: '+String(probe.stderr).slice(-500));
  // A relay that is broken accepts no connector, neither the old nor the new one. Only its new code can repair it, so that goes first.
  let hosted;
  if(config.channelOrigin&&await relayState(config.channelOrigin)==='broken'){
    console.error('The relay does not answer. Its new code and the front door go online first, about two minutes …');
    hosted=(await import('./auto-update.mjs')).publishHosted(root,configPath);console.error('Hosted part: '+hosted);
  }
  const broken=!!hosted&&await relayState(config.channelOrigin)!=='ok';
  const current=sh('plutil',['-extract','EnvironmentVariables.PATH','raw','-o','-',plistPath]);
  const PATH=cleanPath(current.status===0?current.stdout.trim():process.env.PATH);
  let previousRelease=null;try{previousRelease=JSON.parse(fs.readFileSync(path.join(base,'installation.json'))).release;}catch{}
  // Computer use needs Apple's compiler once. Without it everything else still works, so a failure here is told and does not stop the update.
  let computer=null,computerProblem;
  if(!process.env.NAVISH_CONNECTOR_LABEL)try{const m=await import('../runtime/app/src/computer.mjs'),c=await import('../runtime/app/src/config.mjs');m.installHelper(c.ensureBase(c.paths()),{host:path.join(base,'current/runtime/app/src/computer-host.mjs'),agents});computer=m.LABEL;}catch(e){computerProblem=e.message;}
  const job=label+'.update',planFile=path.join(base,'update-plan.json'),jobPlist=path.join(base,'update.plist');
  const own=!process.env.NAVISH_CONNECTOR_LABEL,active=own?path.join((await import('../runtime/app/src/config.mjs')).paths().stateRoot,'active-calls'):undefined;
  fs.writeFileSync(planFile,JSON.stringify({job,computer,active,channelOrigin:config.channelOrigin,hosted,broken,...(own?{root,PATH}:{}),release,previousRelease,configPath,stateDir:config.stateDir,plist:agentPlist({node:process.execPath,release,configPath,stateDir:config.stateDir,PATH}),
    manifest:{sourceSha256,connectorSourceSha256:connectorDigest(),release,configPath,agentPath:plistPath}}),{mode:0o600});
  fs.writeFileSync(jobPlist,`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${job}</string><key>ProgramArguments</key><array>${[process.execPath,path.join(release,'connector/update-agent.mjs'),'--change-over',planFile].map(v=>'<string>'+xml(v)+'</string>').join('')}</array><key>RunAtLoad</key><true/><key>EnvironmentVariables</key><dict>${strings({HOME:home,PATH})}</dict><key>StandardErrorPath</key><string>${xml(path.join(base,'update.log'))}</string></dict></plist>`,{mode:0o600});
  const domain='gui/'+process.getuid();sh('launchctl',['bootout',domain+'/'+job]);
  const r=sh('launchctl',['bootstrap',domain,jobPlist]);if(r.status!==0)throw Error('The update job did not start: '+r.stderr.trim());
  console.log(JSON.stringify({started:true,...(computerProblem?{computerUse:computerProblem}:{}),release,previousRelease,result:path.join(base,'last-update.json')},null,2));
}
if(process.argv[1]===fileURLToPath(import.meta.url)||fs.realpathSync(process.argv[1]??'/')===fileURLToPath(import.meta.url))await main();
