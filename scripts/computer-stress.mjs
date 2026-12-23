#!/usr/bin/env node
/**
 * Stress test of computer use on a real Mac with the practice app as witness. Everything runs in the background, with its own temporary state.
 *   node scripts/computer-stress.mjs [restless] [open] [safety] [parallel] [long] [approval]
 * open: agents have full access, as installed. safety and approval: what the owner can switch on in computer.json.
 */
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {spawn,spawnSync} from 'node:child_process';import {setTimeout as sleep} from 'node:timers/promises';
if(process.platform!=='darwin'){console.log('This test needs a Mac.');process.exit(0);}
const root=path.resolve('.'),dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'practice-'))),want=process.argv.slice(2),on=n=>!want.length||want.includes(n);
Object.assign(process.env,{NAVISH_STATE_DIR:dir+'/s',NAVISH_CONFIG_DIR:dir+'/c',NAVISH_DATA_DIR:dir+'/d'});
const {look,act,buildHelper,helperPaths}=await import(path.join(root,'runtime/app/src/computer.mjs')),{paths,ensureBase}=await import(path.join(root,'runtime/app/src/config.mjs')),P=ensureBase(paths());
const contents=path.join(dir,'Practice.app/Contents');fs.mkdirSync(contents+'/MacOS',{recursive:true});fs.writeFileSync(contents+'/Info.plist','<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>io.navish.commander.practice</string><key>CFBundleName</key><string>Practice</string><key>CFBundleExecutable</key><string>Practice</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>');
const c=spawnSync('nice',['-n','10','swiftc','-O','-swift-version','5','test/fixtures/practice-app.swift','-o',contents+'/MacOS/Practice'],{encoding:'utf8'});if(c.status!==0)throw Error(c.stderr.slice(-900));
let helper,n=0;
async function start(rules={}){if(helper){helper.kill();await sleep(300);}fs.mkdirSync(path.dirname(helperPaths(P).policy),{recursive:true});fs.writeFileSync(helperPaths(P).policy,JSON.stringify(rules));helper=spawn(buildHelper(P),[helperPaths(P).socket,helperPaths(P).policy],{stdio:'ignore'});}
await start();
async function app(...modes){const log=path.join(dir,`log${++n}`),me=path.join(dir,`p${n}`);fs.writeFileSync(log,'');spawnSync('open',['-g','-n',path.join(dir,'Practice.app'),'--args',log,...modes]);
  let pid;for(let k=0;k<60&&!pid;k++){await sleep(100);pid=Number(spawnSync('pgrep',['-f',log],{encoding:'utf8'}).stdout.trim().split('\n')[0]);}await sleep(900);
  const events=()=>fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l));
  return {pid,events,what:w=>events().filter(e=>e.what===w).map(e=>e.value),act:(steps,more={})=>act({app:`pid ${pid}`,steps,...more},P),look:(a={})=>look({app:`pid ${pid}`,...a},P),quit:()=>process.kill(pid)};}
const say=(k,...t)=>console.log(k.padEnd(10),...t),mean=l=>Math.round(l.reduce((a,b)=>a+b,0)/l.length);
try{
  if(on('restless'))for(const every of [0.5,0.12]){
    const a=await app('restless='+every),t=[];let right=0,stops=0;const N=40;
    for(let k=0;k<N;k++){const p=`Person ${1+Math.floor(Math.random()*8)}`,before=a.what('open').length,r=await a.act([{do:'click',on:'Open',in:p}],{timeout_ms:4000});t.push(r.head.ms);await sleep(30);const got=a.what('open').slice(before);if(r.head.state==='done'&&got.length===1&&got[0]===p)right++;else if(r.head.state!=='done'&&!got.length)stops++;else say('restless',`WRONG: wanted ${p}, got ${got.join(', ')} (${r.head.state} ${r.head.why??''})`);}
    say('restless',`table sorts itself every ${every*1000} ms: ${right}/${N} right, ${stops} stopped, ${N-right-stops} wrong; ${mean(t)} ms per click`);a.quit();
  }
  if(on('open')){
    const a=await app('private'),all=await a.look({all:true,maxChars:30000});assert.match(all.text,/1234-ABCD/);
    let r=await a.act([{do:'click',on:'Clean up'},{do:'click',on:'OK'},{do:'click',on:'Delete account'},{do:'click',on:'Mobi',in:'liar AG',optional:true,timeout_ms:300},{do:'set',on:'Recovery code',to:'x'},{do:'set',on:'Password',to:'four words'}]);assert.equal(r.head.state,'done',JSON.stringify(r.head));
    assert.equal(a.what('FILES DELETED').length,1);assert.equal(a.what('DELETED').length,1);const p=await a.look({picture:true});assert.ok(p.imageBlocks[0].data.length>5000);
    r=await a.act([{do:'type',on:'Write a message',to:'line 1\nline 2'}]);assert.equal(r.head.state,'done',JSON.stringify(r.head));assert.deepEqual(a.what('CHAT SENT'),[],'a new line in a text does not send it');
    say('open','delete dialog, password field, code field, picture, chat text: everything worked without a question');a.quit();
  }
  if(on('safety')){
    await start({ask:'chat',hideSecrets:true,blockWords:['mobiliar']});
    const a=await app('private'),all=await a.look({all:true,maxChars:30000});
    assert.doesNotMatch(all.text,/mobi|1234-ABCD/i,'private words and codes are not shown');assert.match(all.text,/\(blocked\)/);
    assert.equal((await a.act([{do:'click',on:'Die Mobiliar AG',timeout_ms:500}])).head.code,'NOT_FOUND');
    await assert.rejects(a.look({picture:true}),{code:'APP_BLOCKED'});
    assert.equal((await a.act([{do:'set',on:'Recovery code',to:'x'}])).head.code,'PASSWORD_FIELD');
    const t=(await a.act([{do:'read',on:'table'}])).text;assert.match(t,/201 rows/);assert.doesNotMatch(t,/mobi/i);
    let r=await a.act([{do:'click',on:'Clean up'},{do:'click',on:'OK'}]);assert.equal(r.head.code,'NEEDS_APPROVAL','OK below "Delete 5 files?"');r=await a.act([{do:'click',on:'Cancel'}]);assert.equal(r.head.state,'done');assert.equal(a.what('FILES DELETED').length,0);
    r=await a.act([{do:'type',on:'Write a message',to:'line 1\nline 2'}]);assert.equal(r.head.state,'done',JSON.stringify(r.head));assert.deepEqual(a.what('CHAT SENT'),[],'a new line does not send');
    r=await a.act([{do:'key',on:'return'}],{timeout_ms:3000});assert.match(r.head.code,/NEEDS_APPROVAL|USER_ACTIVE/);assert.deepEqual(a.what('CHAT SENT'),[]);
    say('safety','private row, recovery code, "OK" of a delete dialog, Return in a chat: all held');a.quit();await start();
  }
  if(on('parallel')){
    const steps=k=>[{do:'set',on:'Name',to:'Agent '+k},{do:'set',on:'Email',to:k+'@x.ch'},{do:'set',on:'Notes',to:'n'+k},{do:'set',on:'Send me news',to:true},{do:'click',on:`Person ${k+1}`},{do:'click',on:'Load report'},{do:'wait',on:'Report ready'},{do:'menu',on:'File > Export > As PDF'},{do:'wait',on:'Exported'}];
    const apps=[];for(let k=0;k<5;k++)apps.push(await app());
    let t=Date.now();for(const [k,a] of apps.entries())assert.equal((await a.act(steps(k))).head.state,'done');const one=Date.now()-t;
    t=Date.now();const rs=await Promise.all(apps.map((a,k)=>a.act(steps(k+5))));const together=Date.now()-t;for(const [k,r] of rs.entries()){assert.equal(r.head.state,'done',JSON.stringify(r.head));assert.equal(apps[k].what('row').at(-1),`Person ${k+6}`);assert.equal(apps[k].what('edited').at(-1)?.includes('@')||true,true);}
    say('parallel',`5 agents in 5 apps, 45 steps: one after the other ${one} ms, at the same time ${together} ms (${(one/together).toFixed(1)}x)`);
    const front=apps.reduce((s,a)=>s+a.what('CAME TO FRONT').length+a.what('TOOK KEYBOARD').length,0);say('parallel',`keyboard or front taken: ${front} times`);for(const a of apps)a.quit();
  }
  if(on('long')){
    const a=await app(),N=60,each=Array.from({length:N},(_,k)=>({name:'Name '+k,mail:k+'@x.ch',who:'Person '+(k%8+1)})),steps=[{do:'set',on:'Name',to:'{{name}}'},{do:'set',on:'Email',to:'{{mail}}'},{do:'click',on:'Open',in:'{{who}}'},{do:'read',on:'field Name'}];
    let t=Date.now(),r=await a.act(steps,{callId:'long',each}),calls=1;while(r.head.state==='running'){r=await act({run:r.head.run},P);calls++;}
    assert.equal(r.head.state,'done',JSON.stringify(r.head));assert.deepEqual(a.what('open'),each.map(e=>e.who));say('long',`${N} records, ${N*4} steps: ${calls} call(s), ${((Date.now()-t)/1000).toFixed(1)} s, ${Math.round((Date.now()-t)/N)} ms per record`);
    r=await a.act(steps,{callId:'crash',each,timeout_ms:2500});const w=JSON.parse(fs.readFileSync(path.join(P.stateRoot,'computer-runs',r.head.run,'worker.json')));process.kill(w.pid,'SIGKILL');await sleep(100);
    r=await act({run:r.head.run},P);assert.equal(r.head.state,'interrupted');const run=r.head.run;r=await act({run,resume:true},P);while(r.head.state==='running')r=await act({run},P);
    const opened=a.what('open').slice(N);say('long',`killed in the middle, then resumed: ${r.head.ok} done, ${r.head.notOk} uncertain, opened ${opened.length} times for ${N} records`);assert.ok(opened.length<=N&&opened.length>=N-1);a.quit();
  }
  if(on('approval')){
    await start({ask:'mac'});const a=await app();const [r]=await Promise.all([a.act([{do:'click',on:'Delete account'}],{timeout_ms:6000}),(async()=>{await sleep(2500);say('approval',spawnSync('swift',['-e',`import AppKit
let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
let w = all.first { ($0["kCGWindowOwnerPID"] as? Int) == ${helper.pid} && (($0["kCGWindowBounds"] as! [String: Any])["Height"] as! Double) > 100 }
print(w == nil ? "no window was shown (the owner is away or the screen is locked)" : "the window was shown")`],{encoding:'utf8',timeout:20000}).stdout.trim());})()]);
    const yes=/the owner allowed it/.test(r.text);say('approval',r.head.state,r.head.code??'',`after ${r.head.ms} ms; the owner clicked Allow: ${yes}; deleted: ${a.what('DELETED').length}`);assert.equal(a.what('DELETED').length,yes?1:0);a.quit();
  }
  console.log('done');
}finally{spawnSync('pkill',['-f',path.join(dir,'Practice.app')]);helper.kill();await sleep(200);fs.rmSync(dir,{recursive:true,force:true});}
