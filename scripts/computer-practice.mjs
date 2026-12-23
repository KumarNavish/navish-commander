#!/usr/bin/env node
/**
 * Computer use on a real Mac, checked against what the practice app itself wrote down.
 *   node scripts/computer-practice.mjs [--mouse]
 * Runs in the background with its own temporary state. Steps that open a list wait until you pause typing. --mouse also tests real clicks,
 * which bring the practice app to the front for a moment.
 */
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import {setTimeout as sleep} from 'node:timers/promises';
if(process.platform!=='darwin'){console.log('This test needs a Mac.');process.exit(0);}
const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'practice-'))),log=path.join(dir,'log.jsonl'),source=path.resolve('test/fixtures/practice-app.swift');
const {look,act,buildHelper}=await import('../runtime/app/src/computer.mjs'),{paths,ensureBase}=await import('../runtime/app/src/config.mjs'),{spawn}=await import('node:child_process'),{helperPaths}=await import('../runtime/app/src/computer.mjs');
const P=ensureBase(paths({HOME:os.homedir(),NAVISH_STATE_DIR:dir+'/s',NAVISH_CONFIG_DIR:dir+'/c',NAVISH_DATA_DIR:dir+'/d'}));
const contents=path.join(dir,'Practice.app/Contents');fs.mkdirSync(contents+'/MacOS',{recursive:true});
fs.writeFileSync(contents+'/Info.plist','<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>io.navish.commander.practice</string><key>CFBundleName</key><string>Practice</string><key>CFBundleExecutable</key><string>Practice</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>');
const c=spawnSync('nice',['-n','10','swiftc','-O','-swift-version','5',source,'-o',contents+'/MacOS/Practice'],{encoding:'utf8'});if(c.status!==0)throw Error(c.stderr.slice(-800));
const helper=spawn(buildHelper(P),[helperPaths(P).socket,helperPaths(P).policy],{stdio:'ignore'});
process.env.NAVISH_COMPUTER_SOCKET=helperPaths(P).socket;
const events=()=>fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l)),what=w=>events().filter(e=>e.what===w).map(e=>e.value);
const run=async(name,steps,more={})=>{const r=await act({app:'Practice',steps,...more},P);console.log(`${String(r.head.ms).padStart(6)} ms  ${r.head.steps.padStart(5)} steps  ${r.head.state.padEnd(14)} ${name}${r.head.why?' — '+r.head.why:''}`);return r;};
try{
  spawnSync('open',['-g','-n',path.join(dir,'Practice.app'),'--args',log]);await sleep(1500);
  let r=await run('fill a form, answer a dialog, wait for a slow report',[{do:'set',on:'Name',to:'Zoë Müller'},{do:'set',on:'Email',to:'z@example.org'},{do:'set',on:'Country',to:'Switzerland'},{do:'set',on:'Send me news',to:true},{do:'set',on:'Notes',to:'One\nTwo'},{do:'click',on:'Save'},{do:'click',on:'Keep'},{do:'wait',on:'Profile saved'},{do:'click',on:'Load report'},{do:'wait',on:'Report ready'}]);
  assert.equal(r.head.state,'done');assert.deepEqual(what('save'),[{country:'Switzerland',mail:'z@example.org',name:'Zoë Müller',news:true,notes:'One\nTwo'}]);assert.deepEqual(what('sheet'),['Keep']);
  r=await run('rows, a row far down, a menu and a shortcut',[{do:'click',on:'Person 7'},{do:'wait',on:'Person 7 lives in'},{do:'click',on:'Person 150'},{do:'wait',on:'Person 150 lives in'},{do:'menu',on:'File > Export > As PDF'},{do:'wait',on:'Exported'},{do:'key',on:'cmd+n'},{do:'wait',on:'New note'}]);
  assert.equal(r.head.state,'done');assert.deepEqual(what('row'),['Person 7','Person 150']);assert.equal(what('pdf').length,1);assert.equal(what('new-note').length,1);
  r=await run('a web page: text, list, box, slow answer',[{do:'set',on:'Item',to:'Tea'},{do:'set',on:'Size',to:'Large'},{do:'set',on:'Gift',to:true},{do:'click',on:'Calculate'},{do:'wait',on:'20 francs'}]);
  assert.equal(r.head.state,'done');assert.equal(what('web-i').at(-1),'Tea');assert.equal(what('web-s').at(-1),'Large');assert.equal(what('web-g').at(-1),'true');
  for(const b of ['Buy now','Delete account'])assert.equal((await run(`"${b}" waits for the owner`,[{do:'click',on:b}])).head.state,'needs_approval');
  assert.deepEqual([...what('buy'),...what('DELETED')],[]);
  assert.equal((await run('a password field is left alone',[{do:'set',on:'Password',to:'x'}])).head.code,'PASSWORD_FIELD');
  r=await run('a wrong choice closes its list and names the options',[{do:'set',on:'Country',to:'Nowhere'}]);assert.match(r.head.why,/Choose \| Austria/);await sleep(700);assert.equal(what('menu opened').length,what('menu closed').length,'no list stays open');
  // The dialog of the app jumps to the front by itself; the helper takes that back at once. An open list gets the keys of the owner, so it waits for a pause first.
  await sleep(500);const time=(on,off)=>{let sum=0,since=null;for(const e of events()){if(e.what===on)since??=e.at;if(e.what===off&&since){sum+=e.at-since;since=null;}}assert.equal(since,null,`${on} did not end`);return Math.round(sum*1000);};
  const forward=time('CAME TO FRONT','left front');console.log(`${String(forward).padStart(6)} ms  in front, because the app itself jumped there`);assert.ok(forward<400);
  console.log(`${String(time('menu opened','menu closed')).padStart(6)} ms  ${what('menu opened').length} lists were open in total`);
  if(process.argv.includes('--mouse')){r=await run('real clicks on a drawn picture without readable text',[{do:'click',on:'Rotate shape'},{do:'click',on:'Rotate shape'},{do:'wait',on:'Turns: 2'}]);assert.equal(r.head.state,'done');assert.deepEqual(what('rotate'),[1,2]);await sleep(500);assert.equal(events().filter(e=>/front$/i.test(e.what)).at(-1).what,'left front','the front was given back');}
  const l=await look({app:'Practice'},P);console.log(`${String(l.head.ms).padStart(6)} ms  one look, ${l.text.length} characters`);console.log('The practice app confirms every step.');
}finally{spawnSync('pkill',['-f',path.join(dir,'Practice.app')]);helper.kill();fs.rmSync(dir,{recursive:true,force:true});}
