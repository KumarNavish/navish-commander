/** The daily clean-up: finished and old goes, everything else stays. */
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {clean,daily} from '../connector/clean.mjs';
const DAY=864e5,later=n=>Date.now()+n*DAY; // ctime cannot be set, so the clock goes forward
function place(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'nc-clean-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const base=root+'/base',state=root+'/state';for(const d of ['releases','libraries'])fs.mkdirSync(path.join(base,d),{recursive:true});for(const d of ['sessions','receipts','searches'])fs.mkdirSync(path.join(state,d),{recursive:true});
  const session=(id,m)=>{fs.mkdirSync(state+'/sessions/'+id);if(m)fs.writeFileSync(state+`/sessions/${id}/meta.json`,JSON.stringify(m));fs.writeFileSync(state+`/sessions/${id}/output.log`,'x');};
  const receipt=(id,s)=>fs.writeFileSync(state+`/receipts/${id}.json`,JSON.stringify({callId:id,state:s}));
  return {root,base,state,session,receipt,left:d=>fs.readdirSync(state+'/'+d).sort()};
}
test('records of finished work go after their time, and nothing else',t=>{
  const {base,state,session,receipt,left}=place(t);
  session('done',{state:'completed',pid:999999});session('runs',{state:'running',pid:999999});session('lives',{state:'completed',helperPid:process.pid});session('unclear',null);session('casepath-1',{state:'completed'});
  receipt('ok','completed');receipt('bad','failed');receipt('odd','uncertain');receipt('held','failed');receipt('open','running');fs.writeFileSync(state+'/receipts/broken.json','{');
  fs.writeFileSync(state+'/uncertain-resources.json',JSON.stringify({resources:{a:{callId:'x',callIds:['held']}}}));
  fs.writeFileSync(state+'/searches/s.json','{"state":"completed"}');fs.writeFileSync(state+'/searches/r.json','{"state":"running"}');fs.writeFileSync(state+'/audit.jsonl','keep');
  const all={sessions:left('sessions'),receipts:left('receipts')},ps=()=>'x';
  assert.deepEqual(clean({base,state,now:later(13),processes:ps}),{});
  assert.deepEqual(clean({base,state,now:later(20),processes:ps,dry:true}),{sessions:1});assert.deepEqual(left('sessions'),all.sessions,'a dry run removes nothing');
  assert.deepEqual(clean({base,state,now:later(20),processes:ps}),{sessions:1});assert.deepEqual(left('sessions'),['casepath-1','lives','runs','unclear']);assert.deepEqual(left('receipts'),all.receipts);
  assert.deepEqual(clean({base,state,now:later(31),processes:ps}),{receipts:2,searches:1});assert.deepEqual(left('receipts'),['broken.json','held.json','odd.json','open.json']);assert.deepEqual(left('searches'),['r.json']);assert.ok(fs.existsSync(state+'/audit.jsonl'));
});
test('old versions go; the installed one, the one before, the newest and every running one stay',t=>{
  const {base,state}=place(t),id=i=>String(i).repeat(16),lib=i=>path.join(base,'libraries',id(i),'node_modules');
  for(const i of ['a','b'])fs.mkdirSync(lib(i),{recursive:true});
  for(let i=1;i<=9;i++){const p=path.join(base,'releases',id(i));fs.mkdirSync(p);fs.symlinkSync(lib(i===2?'a':'b'),p+'/node_modules');fs.utimesSync(p,1e9+i,1e9+i);}
  fs.mkdirSync(path.join(base,'releases/notes'));fs.symlinkSync(path.join(base,'releases',id(4)),path.join(base,'current'));fs.writeFileSync(path.join(base,'installation.json'),JSON.stringify({previousRelease:path.join(base,'releases',id(3))}));
  assert.deepEqual(clean({base,state,processes:()=>''}),{},'without a list of processes nothing is decided');
  const r=clean({base,state,now:later(30),processes:()=>`node ${base}/releases/${id(1)}/src/server.mjs`});
  assert.deepEqual(r,{versions:3,libraries:1});assert.deepEqual(fs.readdirSync(base+'/releases').sort(),[1,3,4,7,8,9].map(id).concat('notes'));assert.deepEqual(fs.readdirSync(base+'/libraries'),[id('b')]);
});
test('once a day, whoever asks',t=>{
  const {base,state}=place(t);assert.ok(daily({base,state}));assert.equal(daily({base,state}),null);assert.ok(daily({base,state,force:true}));
  fs.writeFileSync(base+'/clean.json',JSON.stringify({at:new Date(Date.now()-1.1*DAY).toISOString()}));assert.ok(daily({base,state}));
});
