/** What is on main gets installed by itself, once, and a bad version does not keep coming back. */
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {quiet} from '../connector/update-agent.mjs';
const script=fileURLToPath(new URL('../connector/auto-update.mjs',import.meta.url));
test('main is followed: a new commit is installed once, a failed one is left alone, own changes are never thrown away',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nc-auto-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const origin=root+'/origin',repo=root+'/repo',base=root+'/base',home=root+'/home';for(const d of [origin+'/connector',base,home])fs.mkdirSync(d,{recursive:true});
  const git=(dir,...a)=>{const r=spawnSync('git',['-C',dir,'-c','user.name=t','-c','user.email=t@t',...a],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
  // The updater of this small checkout only notes that it was asked to install.
  const version=(v,{works=true}={})=>{fs.writeFileSync(origin+'/package.json',JSON.stringify({version:v}));fs.writeFileSync(origin+'/package-lock.json',JSON.stringify({version:v,packages:{'':{version:v},x:1}}));fs.writeFileSync(origin+'/.gitignore','node_modules\n');
    fs.writeFileSync(origin+'/connector/update-agent.mjs',`import fs from 'node:fs';fs.appendFileSync(${JSON.stringify(root+'/log')},'${v}\\n');fs.writeFileSync(${JSON.stringify(base+'/last-update.json')},JSON.stringify({state:'${works?'updated':'rolled-back'}',at:String(Math.random()),seconds:1}));`);
    git(origin,'add','-A');git(origin,'commit','-qm',v);return git(origin,'rev-parse','HEAD');};
  git(origin,'init','-q','-b','main');version('1.0.0');git(root,'clone','-q',origin,repo);fs.mkdirSync(repo+'/node_modules/@modelcontextprotocol/sdk',{recursive:true});fs.writeFileSync(repo+'/node_modules/@modelcontextprotocol/sdk/package.json','{}');
  const bin=root+'/bin';fs.mkdirSync(bin);fs.writeFileSync(bin+'/npm',`#!/bin/sh\necho npm >> ${root}/npm\nmkdir -p node_modules/@modelcontextprotocol/sdk; echo '{}' > node_modules/@modelcontextprotocol/sdk/package.json\n`,{mode:0o755});
  const check=(...a)=>spawnSync(process.execPath,[script,...a],{encoding:'utf8',env:{...process.env,HOME:home,PATH:bin+':'+process.env.PATH,NAVISH_UPDATE_BASE:base,NAVISH_UPDATE_REPO:repo}}),state=()=>JSON.parse(fs.readFileSync(base+'/auto-update.json')),log=()=>fs.readFileSync(root+'/log','utf8').trim().split('\n');
  check();assert.deepEqual(log(),['1.0.0']);check();check();assert.deepEqual(log(),['1.0.0'],'the same version is not installed again');
  const two=version('1.1.0');check();assert.deepEqual(log(),['1.0.0','1.1.0']);assert.equal(state().installed,two);assert.equal(state().version,'1.1.0');assert.equal(fs.readFileSync(root+'/npm','utf8').trim(),'npm','libraries only when they changed');
  const bad=version('1.2.0',{works:false});assert.equal(check().status,1);check();assert.deepEqual(log(),['1.0.0','1.1.0','1.2.0'],'a failed version is tried once');assert.equal(state().failed,bad);assert.equal(state().installed,two);assert.equal(git(repo,'rev-parse','HEAD'),two,'the checkout goes back too');
  assert.equal(state().again,null,'a version that does not work is not tried again');
  const four=version('1.3.0');check();assert.equal(state().installed,four);assert.equal(state().failed,undefined);
  // What may be over later is tried again after some time, and not for ever.
  const flaky=text=>{fs.writeFileSync(origin+'/connector/update-agent.mjs',text);git(origin,'add','-A');git(origin,'commit','-qm','flaky');return git(origin,'rev-parse','HEAD');},due=()=>fs.writeFileSync(base+'/auto-update.json',JSON.stringify({...state(),again:state().again&&Date.now()-1}));
  const busy=flaky(`import fs from 'node:fs';fs.appendFileSync(${JSON.stringify(root+'/tried')},'x');console.error('the disk is busy');process.exit(1);`),tried=()=>fs.readFileSync(root+'/tried','utf8').length;
  assert.equal(check().status,1);assert.equal(state().failed,busy);assert.match(state().why,/disk is busy/);assert.ok(state().again>Date.now()+9*60000);check();assert.equal(tried(),1,'not before its time');
  for(let i=2;i<=6;i++){due();check();assert.equal(tried(),i);}due();check();assert.equal(tried(),6,'after some tries it is over');assert.equal(state().installed,four);
  fs.writeFileSync(repo+'/package.json','{"mine":1}');version('1.4.0');assert.equal(check().status,1);assert.match(state().why,/changes of its own/);assert.equal(fs.readFileSync(repo+'/package.json','utf8'),'{"mine":1}');
  git(repo,'checkout','-q','--','package.json');check('--now');assert.equal(state().version,'1.4.0');
  // A version from an open pull request is installed by hand; main is still behind it and must not take its place.
  const ahead=(()=>{git(repo,'checkout','-q','-b','ahead');fs.writeFileSync(repo+'/new','1');git(repo,'add','-A');git(repo,'commit','-qm','ahead');return git(repo,'rev-parse','HEAD');})();fs.writeFileSync(base+'/auto-update.json',JSON.stringify({installed:ahead,version:'1.5.0'}));const n=log().length;check();check();assert.equal(log().length,n);assert.match(check('--now').stdout,/newer-than-main/);assert.equal(state().installed,ahead);
  // The same after the first part of the branch was merged on GitHub: main has a merge commit that the branch does not know, but no file that it lacks.
  git(repo,'push','-q','origin','ahead');git(origin,'merge','-q','--no-ff','-m','merge','ahead');git(repo,'checkout','-q','ahead');fs.writeFileSync(repo+'/newer','1');git(repo,'add','-A');git(repo,'commit','-qm','newer');const newer=git(repo,'rev-parse','HEAD');
  fs.writeFileSync(base+'/auto-update.json',JSON.stringify({installed:newer,version:'1.6.0'}));check();assert.equal(log().length,n,'main must not replace the newer version of the branch');assert.equal(state().installed,newer);
  git(origin,'commit','-q','--allow-empty','-m','x');fs.writeFileSync(origin+'/other','1');git(origin,'add','-A');git(origin,'commit','-qm','something else');check();assert.equal(log().length,n+1,'what is only on main does get installed');
  git(repo,'remote','set-url','origin',root+'/nowhere');assert.match(check('--now').stdout,/github-not-reached/);
});
test('the change-over waits for running calls, but not for ever',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nc-quiet-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(dir+'/a.json','');setTimeout(()=>fs.rmSync(dir+'/a.json'),500);let s=Date.now();assert.equal(await quiet(dir,5000,300),true);assert.ok(Date.now()-s>=750);
  fs.writeFileSync(dir+'/b.json','');s=Date.now();await quiet(dir,1000,300);assert.ok(Date.now()-s<1600,'after the limit the update goes on');
  fs.utimesSync(dir+'/b.json',1,1);assert.equal(await quiet(dir,5000,300),true,'what a crash left behind counts no longer');
});
