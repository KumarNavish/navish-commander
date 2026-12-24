#!/usr/bin/env node
/**
 * Keeps this computer on the newest version of the main branch on GitHub. A LaunchAgent runs it every five minutes; usually it only asks GitHub for one number.
 * A new version is installed at a moment when nothing runs, and the old one comes back by itself if the new one does not connect (update-agent.mjs).
 * Local clients follow through live.mjs, hosted ones get their tools from this computer. The hosted code itself is published only when it changed.
 * Whoever can push to main decides what runs here: keep that right to yourself.
 *   navish-update            the same, now
 */
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';import {setTimeout as sleep} from 'node:timers/promises';
import {daily} from './clean.mjs';
const home=os.homedir(),base=process.env.NAVISH_UPDATE_BASE||path.join(home,'.local/share/navish-chatgpt-connector'),repo=process.env.NAVISH_UPDATE_REPO||path.join(home,'.local/share/navish-commander-src');
const file=path.join(base,'auto-update.json'),lock=path.join(base,'auto-update.lock'),now=process.argv.includes('--now');
const read=f=>{try{return JSON.parse(fs.readFileSync(f,'utf8'));}catch{return {};}},say=m=>console.log(JSON.stringify({at:new Date().toISOString(),...m}));
// Somebody is looking at a terminal: say what takes so long.
const step=m=>{if(now)console.error(m);};
const run=(cmd,args,o={})=>spawnSync(cmd,args,{encoding:'utf8',timeout:120000,cwd:repo,env:{...process.env,GIT_TERMINAL_PROMPT:'0',NAVISH_UPDATER:'1'},...o}),git=(...a)=>{const r=run('git',a);return r.status===0?r.stdout.trim():null;};
const save=s=>{fs.writeFileSync(file+'.new',JSON.stringify(s,null,2));fs.renameSync(file+'.new',file);};
async function main(){
  // Once a day, also when GitHub is not reachable. A problem there never keeps an update away.
  try{const r=daily({base,state:process.env.NAVISH_STATE_DIR||path.join(home,'.local/state/navish-commander')});if(r&&Object.keys(r.removed).length)say({state:'cleaned',removed:r.removed,seconds:r.seconds});}catch(e){say({state:'not-cleaned',why:e.message});}
  const s=read(file),remote=git('ls-remote','origin','refs/heads/main')?.split(/\s/)[0];
  if(!/^[a-f0-9]{40}$/.test(remote??'')){if(now)say({state:'github-not-reached'});return;}
  if(remote===s.installed||!now&&(remote===s.older||remote===s.failed&&!(s.again&&Date.now()>=s.again))){if(now)say({state:'up-to-date',version:s.version});return;}
  try{fs.mkdirSync(lock);}catch{if(Date.now()-(fs.statSync(lock,{throwIfNoEntry:false})?.mtimeMs??0)<90*60000){if(now)say({state:'another-update-runs'});return;}}
  step('A new version is on GitHub. Getting it …');
  const was=git('rev-parse','HEAD'),stop=(why,bad=false)=>{
    if(was&&git('rev-parse','HEAD')!==was)git('checkout','-q','--detach',was);
    // A version that does not work here is left alone. Everything else, such as no network or a computer that is too busy, may be over later.
    const tries=(s.failed===remote?s.tries??1:0)+1,again=bad||tries>5?null:Date.now()+tries*10*60000;
    save({...s,failed:remote,why,tries,again,at:new Date().toISOString()});say({state:'not-installed',commit:remote.slice(0,7),why,...(again?{again:new Date(again).toISOString()}:{})});process.exitCode=1;
  };
  try{
    if(git('status','--porcelain','--untracked-files=no')!=='')return stop(`${repo} has changes of its own`);
    if(git('fetch','-q','origin','refs/heads/main')===null)return stop('git could not get the version');
    // Installed can be newer than main, while a pull request is still open. Never go back to something that is already contained in it.
    // The merge commit of a pull request is not part of the branch that goes on, but its files are: compare them, not only the history.
    const shared=s.installed&&git('merge-base',remote,s.installed);
    if(shared&&(shared===remote||git('rev-parse',shared+'^{tree}')===git('rev-parse',remote+'^{tree}'))){save({...s,older:remote});if(now)say({state:'installed-is-newer-than-main',version:s.version});return;}
    if(git('checkout','-q','--detach',remote)===null)return stop('git could not get the version');
    // Our own version number is in this file as well, and it says nothing about the libraries.
    const l=read(path.join(repo,'package-lock.json'));delete l.version;if(l.packages?.[''])delete l.packages[''].version;const sum=crypto.createHash('sha256').update(JSON.stringify(l)).digest('hex');
    if(sum!==s.libraries||!fs.existsSync(path.join(repo,'node_modules/@modelcontextprotocol/sdk/package.json'))){step('Installing its libraries …');const r=run('npm',['ci','--ignore-scripts','--no-audit','--no-fund'],{timeout:600000});if(r.status!==0)return stop('npm: '+String(r.stderr).slice(-300));}
    const result=path.join(base,'last-update.json'),before=read(result).at;step('Trying it out and installing it at a quiet moment. This can take some minutes, longer if the relay needs a repair …');
    const r=run(process.execPath,[path.join(repo,'connector/update-agent.mjs')],{timeout:1800000});if(r.status!==0)return stop(r.error?.code==='ETIMEDOUT'?'it took longer than half an hour':String(r.stderr).slice(-400));
    let done={};for(const end=Date.now()+12*60000;Date.now()<end;await sleep(500)){done=read(result);if(done.at&&done.at!==before)break;}
    if(done.state!=='updated')return stop('the new version did not connect: '+(done.state??'no answer'),true);
    const version=read(path.join(repo,'package.json')).version,next={installed:remote,version,libraries:sum,at:new Date().toISOString()};save(next);say({state:'installed',version,commit:remote.slice(0,7),seconds:done.seconds});
    // While the relay was broken, the update has already published the hosted part.
    if(done.hosted){save({...next,hosted:done.hosted});say({state:'hosted',result:done.hosted});}else await hosted(next);
  }finally{fs.rmSync(lock,{recursive:true,force:true});}
}
/** Publishes the hosted code of a checkout. It never opens a sign-in by itself. */
export function publishHosted(root,configPath){
  const r=run(process.execPath,[path.join(root,'connector/publish.mjs'),...(configPath?[configPath]:[])],{cwd:root,timeout:420000,...(process.stderr.isTTY?{stdio:['ignore','inherit','pipe']}:{})});
  return r.status===0?'published':r.status===4?'the front door only: '+String(r.stderr).split('\n').find(l=>/Cloudflare|still reports/.test(l)):r.status===3?'needs navish-publish: the Cloudflare sign-in has expired':'failed: '+String(r.stderr).slice(-300);
}
/** The hosted code changes rarely. It goes out only when it differs from what is online. A relay that is broken gets it as well. */
async function hosted(s){
  let config;try{config=JSON.parse(fs.readFileSync(path.join(home,'.config/navish-chatgpt-connector/agent.json')));}catch{return;}if(!config.channelOrigin)return;
  const {connectorDigest}=await import(path.join(repo,'connector/source-digest.mjs')),want=connectorDigest(),online=await fetch(config.channelOrigin+'/health',{signal:AbortSignal.timeout(10000)}).then(r=>r.ok?r.json():r.status>=500?{}:null).catch(()=>null);
  if(!online||online.connector?.sourceSha256===want)return;
  step('Publishing the hosted part, about two minutes …');const done=publishHosted(repo);save({...s,hosted:done});say({state:done==='published'?'hosted-published':'hosted-not-published',...(done==='published'?{}:{why:done})});
}
if(process.argv[1]&&fs.realpathSync(process.argv[1])===fileURLToPath(import.meta.url))await main();
