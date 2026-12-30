import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import net from 'node:net';import os from 'node:os';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
async function lab(answer){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nc-compute-')),sock=path.join(dir,'y.sock'),seen=[];
  const broker=answer&&net.createServer(c=>{let b='';c.on('data',d=>{b+=d;if(!b.includes('\n'))return;const q=JSON.parse(b);seen.push(q);const r=answer(q);if(r===null)c.destroy();else c.end(JSON.stringify(r)+'\n');});c.on('error',()=>{});});
  if(broker)await new Promise(ok=>broker.listen(sock,ok));
  const client=new Client({name:'t',version:'1'});
  await client.connect(new StdioClientTransport({command:process.execPath,args:[path.join(root,'src/server.mjs')],env:{...process.env,HOME:dir,SWITCHYARD_SOCK:sock,NAVISH_CONFIG_DIR:dir+'/c',NAVISH_STATE_DIR:dir+'/s',NAVISH_DATA_DIR:dir+'/d'},stderr:'pipe'}));
  return {seen,dir,client,call:async a=>{const r=await client.callTool({name:'commander_compute',arguments:a});return {text:r.content[0].text,isError:!!r.isError};},close:async()=>{await client.close();broker?.close();fs.rmSync(dir,{recursive:true,force:true});}};
}
test('compute passes the work on and shows the result',async()=>{
  const l=await lab(q=>({result:q.method==='submit'?{batch:'b1',finished:true,counts:{ok:1},jobs:[{id:'k1',state:'ok',content:{'m.json':'{"loss": 0.5}'},stdout_tail:'ü done\n'}]}:{echo:q}}));
  try{
    const r=await l.call({callId:'a',cmd:'python t.py --lr {lr}',minutes:5,files:{'t.py':'print("ü")\n'},sweep:{lr:[0.1,'x']},compare:true,code_dir:undefined});
    assert.ok(!r.isError);assert.match(r.text,/loss/);assert.match(r.text,/ü done/);
    assert.deepEqual(l.seen[0],{once:1,method:'submit',params:{cmd:'python t.py --lr {lr}',minutes:5,files:{'t.py':'print("ü")\n'},sweep:{lr:[0.1,'x']},compare:true,wait:40}});
    await l.call({callId:'b',cmd:'x',minutes:10080,code_dir:'~/p',wait:0,data:['studio:/scratch/$USER/a.npz'],pausable:true,after:['b0'],backup:true});assert.deepEqual([l.seen[1].params.after,l.seen[1].params.backup],[['b0'],true]);assert.equal(l.seen[1].params.code_dir,l.dir+'/p');assert.equal(l.seen[1].params.wait,0);assert.deepEqual([l.seen[1].params.data,l.seen[1].params.pausable],[['studio:/scratch/$USER/a.npz'],true]);
    await l.call({callId:'c',action:'wait',batch:'b1',wait:5});assert.deepEqual(l.seen[2].params,{batch:'b1',seconds:5,until:'any'});
    await l.call({callId:'d',action:'logs',id:'k1',stream:'stdout'});assert.deepEqual(l.seen[3],{once:1,method:'logs',params:{id:'k1',stream:'stdout'}});
    await l.call({callId:'e',action:'cancel',id:'k1'});assert.deepEqual(l.seen[4].params,{ids:['k1']});
    await l.call({callId:'f',action:'status'});assert.equal(l.seen[5].method,'resources');
    for(const bad of [{callId:'g',cmd:'x'},{callId:'h',minutes:3},{callId:'i',action:'logs'}])assert.ok((await l.call(bad)).isError);
    assert.equal(l.seen.length,6);
    const look=async a=>{const r=await l.client.callTool({name:'commander_compute_results',arguments:a});return {text:r.content[0].text,isError:!!r.isError};};
    assert.match((await look({batch:'b1',until:'all',wait:3})).text,/echo/);assert.deepEqual(l.seen[6],{once:1,method:'wait',params:{batch:'b1',seconds:3,until:'all'}});
    await look({batch:['b1','b2'],into:'~/r',wait:3});assert.deepEqual(l.seen.splice(7,1)[0].params,{batch:['b1','b2'],seconds:3,until:'any',into:l.dir+'/r'});
    await look({action:'logs',id:'k1',lines:5});assert.deepEqual(l.seen[7].params,{id:'k1',lines:5});await look({action:'status'});assert.equal(l.seen[8].method,'resources');
    for(const bad of [{},{action:'logs'},{action:'cancel',id:'k1'},{action:'run',cmd:'x',minutes:1}])assert.ok((await look(bad)).isError);assert.equal(l.seen.length,9,'reading cannot start or stop anything');
    const tools=(await l.client.listTools()).tools;assert.equal(tools.find(t=>t.name==='commander_compute_results').annotations.readOnlyHint,true);assert.equal(tools.find(t=>t.name==='commander_compute').annotations.readOnlyHint,false);
  }finally{await l.close();}
});
test('the compute tools have no limits of their own',async()=>{
  // The owner, 30 December 2026: no made-up rules. Switchyard decides; a bound may stand here only if the hardware or one chat call sets it.
  const allowed={gpus:8,vram_gb:1000,wait:45,lines:2000};  // GPUs of one machine, memory of one card, the time a chat waits for one call, the length of one answer
  const l=await lab(q=>({result:{echo:q.params}}));
  try{
    const bounds=(o,name)=>o&&typeof o==='object'?Object.entries(o).flatMap(([k,v])=>['maximum','exclusiveMaximum','maxItems','maxLength','maxProperties'].includes(k)?[[name,k,v]]:bounds(v,name)):[];
    for(const t of (await l.client.listTools()).tools.filter(t=>/^commander_compute(_results)?$/.test(t.name)))for(const [name,schema] of Object.entries(t.inputSchema.properties)){
      if(['callId','device','into','code_dir','batch','id'].includes(name)){assert.ok(!bounds(schema,name).some(b=>b[1]==='maxItems'),name);continue;}
      for(const [n,k,v] of bounds(schema,name))assert.ok(k==='maximum'&&(allowed[n]===v||v===Number.MAX_SAFE_INTEGER),`${t.name}.${n} has ${k} ${v}: who asked for it?`);
    }
    const many=Array.from({length:300},(_,i)=>`studio:/scratch/$USER/${'x'.repeat(320)}/${i}`),after=Array.from({length:150},(_,i)=>'b'+i);
    const r=await l.call({callId:'big',cmd:'x'.repeat(40000),minutes:43200,pausable:true,per_gpu:40,data:many,expect:many,after});assert.ok(!r.isError,r.text.slice(0,300));
    const p=l.seen[0].params;assert.deepEqual([p.minutes,p.per_gpu,p.data.length,p.expect.length,p.after.length,p.cmd.length],[43200,40,300,300,150,40000]);
    const w=await l.client.callTool({name:'commander_compute_results',arguments:{batch:Array.from({length:250},(_,i)=>'b'+i),wait:1}});assert.ok(!w.isError);assert.equal(l.seen[1].params.batch.length,250);
  }finally{await l.close();}
});
test('compute says clearly what is wrong',async()=>{
  let mode='refuse';const l=await lab(()=>mode==='refuse'?{error:'Syntax error in t.py, line 3'}:null);
  try{
    let r=await l.call({callId:'a',cmd:'x',minutes:1});assert.ok(r.isError);assert.match(r.text,/Syntax error in t.py, line 3/);
    mode='die';r=await l.call({callId:'b',cmd:'x',minutes:1});assert.equal(l.seen.length,3,'asked once more after the lost answer');await l.call({callId:'c',cmd:'x',minutes:1,rerun:true});assert.equal(l.seen.length,4,'a request for new work is never repeated by itself');assert.ok(r.isError);assert.match(r.text,/Send the same request again/);
  }finally{await l.close();}
  const none=await lab(null);
  try{const r=await none.call({callId:'a',action:'status'});assert.ok(r.isError);assert.match(r.text,/yard daemon/);}finally{await none.close();}
});
test('compute waits while the broker restarts',async()=>{
  const l=await lab(null),file=path.join(l.dir,'y.sock');let broker;
  try{
    fs.mkdirSync(path.join(l.dir,'Library/LaunchAgents'),{recursive:true});fs.writeFileSync(path.join(l.dir,'Library/LaunchAgents/com.switchyard.broker.plist'),'');
    setTimeout(()=>{broker=net.createServer(c=>{c.on('data',()=>c.end('{"result": {"batch": "b9"}}\n'));c.on('error',()=>{});});broker.listen(file);},1500);
    const r=await l.call({callId:'a',cmd:'x',minutes:1});assert.ok(!r.isError,r.text);assert.match(r.text,/b9/);
  }finally{broker?.close();await l.close();}
});
