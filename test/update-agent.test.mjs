import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {cleanPath} from '../connector/update-agent.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));

test('the PATH for commands keeps the owner order and drops repeats, missing folders and session folders',()=>{
  const have=new Set(['/a','/b','/x/local-agent-mode-sessions/1/bin']);
  assert.equal(cleanPath('/a:/b:/a:/gone:/x/local-agent-mode-sessions/1/bin',p=>have.has(p)),'/a:/b');
});

/** A small stand-in for launchctl and plutil: it starts and stops the program that a plist names. */
const fakeLaunchctl=`#!/usr/bin/env node
const fs=require('fs'),cp=require('child_process'),dir=process.env.FAKE_LAUNCHD,[cmd,target,plist]=process.argv.slice(2);
const pid=l=>{try{return Number(fs.readFileSync(dir+'/'+l+'.pid','utf8'));}catch{return 0;}};
const label=t=>t.split('/').pop();
if(cmd==='print')process.exit(pid(label(target))?0:113);
if(cmd==='bootout'){const l=label(target),p=pid(l);if(!p)process.exit(3);fs.rmSync(dir+'/'+l+'.pid');try{process.kill(-p,'SIGTERM');}catch{}process.exit(0);}
if(cmd==='bootstrap'){const x=fs.readFileSync(plist,'utf8'),l=x.match(/<key>Label<\\/key><string>([^<]*)/)[1];
 if(pid(l))process.exit(5);
 const args=[...x.match(/<key>ProgramArguments<\\/key><array>(.*?)<\\/array>/s)[1].matchAll(/<string>([^<]*)<\\/string>/g)].map(m=>m[1]);
 const err=fs.openSync(x.match(/<key>StandardErrorPath<\\/key><string>([^<]*)/)[1],'a');
 const env={...process.env};const c=cp.spawn(args[0],args.slice(1),{detached:true,stdio:['ignore','ignore',err],env});
 fs.writeFileSync(dir+'/'+l+'.pid',String(c.pid));c.unref();process.exit(0);}
process.exit(1);
`;
async function scenario(t,{newWorks,relay}){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'navish-update-'));t.after(()=>{for(const f of fs.readdirSync(home+'/launchd'))try{process.kill(-Number(fs.readFileSync(home+'/launchd/'+f)),'SIGKILL');}catch{}fs.rmSync(home,{recursive:true,force:true});});
  const base=home+'/.local/share/navish-chatgpt-connector',conf=home+'/.config/agent.json',state=home+'/state',label='io.navish.commander.test-'+process.pid; // never the name of a real service
  for(const d of [home+'/launchd',home+'/bin',home+'/.config',state,base+'/releases/old/connector',home+'/Library/LaunchAgents'])fs.mkdirSync(d,{recursive:true});
  fs.writeFileSync(home+'/bin/launchctl',fakeLaunchctl,{mode:0o755});
  fs.writeFileSync(home+'/bin/plutil',`#!/bin/sh\nprintf '%s\\n' "$PATH:/not/there"\n`,{mode:0o755});
  const agent=ok=>`import fs from 'node:fs';const c=JSON.parse(fs.readFileSync(process.argv[2]));process.stderr.write(JSON.stringify({event:'started',server:c.server})+'\\n');${ok?`process.stderr.write(JSON.stringify({event:'channel-ready'})+'\\n');`:''}setInterval(()=>{},1000);`;
  // A copy of this checkout whose agent only reports whether it connected.
  // The relay answers with this number; the file changes it.
  let channelOrigin;if(relay){fs.writeFileSync(home+'/relay',String(relay.status));const server=spawn(process.execPath,['-e',`require('http').createServer((q,r)=>{r.statusCode=Number(require('fs').readFileSync(process.env.HOME+'/relay','utf8'));r.end('{}');}).listen(0,'127.0.0.1',function(){console.log(this.address().port);});`],{stdio:['ignore','pipe','inherit'],env:{...process.env,HOME:home}});t.after(()=>server.kill());channelOrigin='http://127.0.0.1:'+String(await new Promise(r=>server.stdout.once('data',r))).trim();}
  const src=home+'/checkout';fs.mkdirSync(src);
  for(const n of ['src','runtime','connector','package.json','package-lock.json','netlify','netlify.toml'])fs.cpSync(root+n,src+'/'+n,{recursive:true});
  fs.symlinkSync(fs.realpathSync(root+'node_modules'),src+'/node_modules');
  fs.writeFileSync(src+'/connector/agent.mjs',relay?`import fs from 'node:fs';process.stderr.write('{"event":"local-server-ready"}\\n');if(${newWorks}&&fs.readFileSync(process.env.HOME+'/relay','utf8')==='200')process.stderr.write('{"event":"channel-ready"}\\n');setInterval(()=>{},1000);`:agent(newWorks));
  if(relay)fs.writeFileSync(src+'/connector/publish.mjs',`import fs from 'node:fs';if(process.env.NAVISH_UPDATER!=='1'||process.argv[2]!==process.env.HOME+'/.config/agent.json')process.exit(9);${relay.repairs?`fs.writeFileSync(process.env.HOME+'/relay','200');`:'process.exit(3);'}`);
  fs.writeFileSync(base+'/releases/old/connector/agent.mjs',agent(true));
  const plist=`${home}/Library/LaunchAgents/${label}.plist`,oldServer=base+'/releases/old/src/server.mjs';
  fs.writeFileSync(conf,JSON.stringify({server:oldServer,stateDir:state,agentToken:'keep-me',...(channelOrigin?{channelOrigin}:{})}));
  fs.writeFileSync(plist,`<plist><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>${process.execPath}</string><string>${base}/releases/old/connector/agent.mjs</string><string>${conf}</string></array><key>StandardErrorPath</key><string>${state}/stderr.log</string></dict></plist>`);
  fs.writeFileSync(base+'/installation.json',JSON.stringify({release:base+'/releases/old'}));
  fs.writeFileSync(home+'/mac.mjs',`Object.defineProperty(process,'platform',{value:'darwin'});`);
  const env={...process.env,HOME:home,FAKE_LAUNCHD:home+'/launchd',PATH:home+'/bin:'+process.env.PATH,NAVISH_CONNECT_WAIT_MS:'3000',NAVISH_CONNECTOR_LABEL:label};
  assert.equal(spawnSync('launchctl',['bootstrap','gui/0',plist],{env}).status,0);
  const before=fs.readFileSync(plist,'utf8');
  const r=spawnSync(process.execPath,['--import',pathToFileURL(home+'/mac.mjs').href,src+'/connector/update-agent.mjs',conf],{env,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
  for(const end=Date.now()+30000;Date.now()<end&&!fs.existsSync(base+'/last-update.json');)await sleep(100);
  await sleep(300);
  const alive=()=>{try{process.kill(Number(fs.readFileSync(home+'/launchd/'+label+'.pid')),0);return true;}catch{return false;}};
  return {result:JSON.parse(fs.readFileSync(base+'/last-update.json')),started:JSON.parse(r.stdout),config:JSON.parse(fs.readFileSync(conf)),plist:fs.readFileSync(plist,'utf8'),before,base,oldServer,alive:alive(),log:fs.readFileSync(state+'/stderr.log','utf8')};
}
test('an update takes over only after the new connector has connected',async t=>{
  const s=await scenario(t,{newWorks:true});
  assert.equal(s.result.state,'updated',JSON.stringify(s.result));assert.ok(s.alive);
  assert.equal(s.config.server,s.started.release+'/src/server.mjs');assert.equal(s.config.agentToken,'keep-me');
  assert.equal(fs.realpathSync(s.base+'/current'),fs.realpathSync(s.started.release));
  // The libraries are there once, without the tools that only publish and test.
  const libs=fs.realpathSync(s.started.release+'/node_modules');assert.ok(fs.lstatSync(s.started.release+'/node_modules').isSymbolicLink());assert.ok(libs.startsWith(fs.realpathSync(s.base+'/libraries')));
  assert.ok(fs.existsSync(libs+'/@modelcontextprotocol/sdk/package.json'));assert.ok(!fs.existsSync(libs+'/wrangler'));assert.ok(!fs.existsSync(libs+'/@cloudflare'));
  assert.match(s.plist,/<string>Interactive<\/string>/);assert.doesNotMatch(s.plist,/not\/there|LowPriorityIO|<key>Nice/);
});
test('an update that does not connect goes back to the previous connector by itself',async t=>{
  const s=await scenario(t,{newWorks:false});
  assert.equal(s.result.state,'rolled-back',JSON.stringify(s.result));assert.ok(s.alive);
  assert.equal(s.config.server,s.oldServer);assert.equal(s.config.agentToken,'keep-me');assert.equal(s.plist,s.before);
  assert.ok(!fs.existsSync(s.base+'/current'));
  assert.ok(s.log.trimEnd().endsWith('{"event":"channel-ready"}'));
});
test('a broken relay gets its new code first, because it cannot accept any connector before',async t=>{
  const s=await scenario(t,{newWorks:true,relay:{status:500,repairs:true}});
  assert.equal(s.result.state,'updated',JSON.stringify(s.result));assert.equal(s.result.hosted,'published');assert.equal(s.result.relay,undefined);assert.ok(s.alive);
});
test('when the relay stays broken, going back would not help: the new version stays and says why',async t=>{
  const s=await scenario(t,{newWorks:true,relay:{status:500}});
  assert.equal(s.result.state,'updated',JSON.stringify(s.result));assert.equal(s.result.relay,'broken');assert.match(s.result.hosted,/sign-in has expired/);assert.ok(s.alive);
  assert.equal(s.config.server,s.started.release+'/src/server.mjs');
});
test('a new version that does not connect to a relay that works is not kept, and nothing is published',async t=>{
  const s=await scenario(t,{newWorks:false,relay:{status:200,repairs:true}});
  assert.equal(s.result.state,'rolled-back',JSON.stringify(s.result));assert.equal(s.result.hosted,undefined);assert.equal(s.config.server,s.oldServer);
});
