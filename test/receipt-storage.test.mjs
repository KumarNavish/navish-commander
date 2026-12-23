import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {paths,ensureBase} from '../runtime/app/src/config.mjs';
import {beginCall,loadReceipt,saveReceipt,recoverRunningReceipts} from '../runtime/app/src/receipts.mjs';

test('terminal replacement leaves admission evidence intact until recovery',()=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'navish-receipt-link-')),P=ensureBase(paths({HOME:home}));
  const r=beginCall({callId:'atomic',intent:{tool:'fixture'},resources:[],mutating:true},P).receipt;
  const active=path.join(P.stateRoot,'active-calls/atomic.json');
  saveReceipt({...r,state:'completed',result:{verified:true}},P);
  // Models a crash between terminal publication and active-record removal.
  assert.equal(JSON.parse(fs.readFileSync(active)).state,'running');
  assert.equal(loadReceipt('atomic',P).state,'completed');
  recoverRunningReceipts(P,{force:true});
  assert.equal(fs.existsSync(active),false);
  assert.equal(beginCall({callId:'atomic',intent:{tool:'fixture'},resources:[],mutating:true},P).replay,true);
});
import {prepareClaim} from '../runtime/app/src/receipts.mjs';import {callTool} from '../runtime/app/src/core.mjs';import {startProcessTool} from '../runtime/app/src/process.mjs';
const home=()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'nc-power-'));return {root,P:ensureBase(paths({HOME:root}))};};
test('a claim that was only prepared blocks nothing and is replaced by none',async()=>{
  const {root,P}=home();try{
    const spec={callId:'p1',intent:{tool:'fixture'},resources:['fs:/x'],mutating:true};await prepareClaim(spec,P);                          // The process dies here.
    const again=await prepareClaim(spec,P),r=beginCall(spec,P,{},again);assert.equal(r.replay,false);assert.equal(beginCall(spec,P).replay,true);
    await assert.rejects(async()=>beginCall({...spec,callId:'p2'},P,{},await prepareClaim({...spec,callId:'p2'},P)),{code:'RESOURCE_BUSY'});
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('after a power failure a call whose ending was lost is uncertain and never runs again',async()=>{
  const {root,P}=home(),file=root+'/effect';try{
    const run=id=>callTool({tool:'write_file',args:{path:file,content:'x',mode:'append'},callId:id},P);assert.equal((await run('a')).state,'completed');
    // The ending did not reach the disk: the record is empty, and the claim is gone or still there.
    const receipt=path.join(P.receiptsDir,'a.json'),whole=fs.readFileSync(receipt,'utf8');fs.writeFileSync(receipt,'');
    let r=await run('a');assert.equal(r.state,'uncertain');assert.match(r.reason,/may have run/);assert.equal(fs.readFileSync(file,'utf8'),'x');
    fs.writeFileSync(path.join(P.stateRoot,'active-calls/a.json'),JSON.stringify({...JSON.parse(whole),state:'running',result:undefined,owner:{pid:999999,instanceId:'gone'}}));
    assert.equal((await callTool({tool:'write_file',args:{path:root+'/other',content:'y'},callId:'b'},P)).state,'completed','other work goes on');
    r=await run('a');assert.equal(r.state,'uncertain');assert.equal(fs.readFileSync(file,'utf8'),'x');
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('one supervisor does command after command, and a command outlives its server',async()=>{
  const {root,P}=home();try{
    const go=(id,command,more={})=>startProcessTool({sessionId:id,command,shell:'/bin/sh',transport:'auto',cwd:root,timeout_ms:4000,...more},P),a=await go('s1','echo one; exit 3',{env:{ONLY_HERE:'1'}}),b=await go('s2','echo "two ${ONLY_HERE:-clean}"');
    assert.deepEqual([a.exitCode,a.output.trim(),b.exitCode,b.output.trim()],[3,'one',0,'two clean'],'nothing of one command reaches the next');
    // The helper reports back a moment after the reply. On a slow computer the second command can be quicker than that.
    let again=b,before=a;for(let k=0;k<20&&again.helperPid!==before.helperPid;k++){await new Promise(ok=>setTimeout(ok,100));before=again;again=await go('again'+k,'true');}assert.equal(again.helperPid,before.helperPid,'one helper after another command');
    const [c,d]=await Promise.all([go('s3','sleep 0.4; echo c'),go('s4','echo d')]);assert.notEqual(c.helperPid,d.helperPid);assert.deepEqual([c.output.trim(),d.output.trim()],['c','d']);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});
