import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import net from 'node:net';
import {spawn} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {runChannelAgent} from '../connector/channel-agent.mjs';import {executeJournaledJob} from '../connector/journal.mjs';
import {sha} from '../connector/auth.mjs';import {canonical,toolResult} from '../connector/queue.mjs';import {createChannelClient} from '../connector/channel-client.mjs';
const catalog=JSON.parse(fs.readFileSync(new URL('../connector/catalog.json',import.meta.url)));
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),delay=ms=>new Promise(r=>setTimeout(r,ms));

// Commander runs from Node 22.16; wrangler, which imitates Cloudflare here and publishes the relay, wants 22.19.
const [major,minor]=process.versions.node.split('.').map(Number),skip=major>22||minor>=19?false:'wrangler needs Node 22.19';
test('the relay goes on when its database refuses, runs nothing twice, and reads few rows',{timeout:170000,skip},async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'navish-refuse-')),config=JSON.parse(fs.readFileSync(path.join(repo,'connector/channel/wrangler.jsonc')));
  fs.mkdirSync(root+'/journal');fs.writeFileSync(root+'/wrangler.json',JSON.stringify({...config,main:path.join(repo,'test/fixtures/refusing-relay.mjs')}));
  const listener=net.createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));const port=listener.address().port;await new Promise(r=>listener.close(r));
  const origin='http://127.0.0.1:'+port,serverToken=crypto.randomBytes(32).toString('hex'),agentToken=crypto.randomBytes(32).toString('hex');
  let log='',stopping=false,agent;const ran=[],agentLog=[],sockets=[];
  const worker=spawn(process.execPath,[path.join(repo,'node_modules/wrangler/bin/wrangler.js'),'dev','--local','--ip','127.0.0.1','--port',String(port),'--config',root+'/wrangler.json','--persist-to',root+'/cloud','--var','SERVER_TOKEN:'+serverToken,'--var','AGENT_TOKEN:'+agentToken],
    {cwd:repo,env:{...process.env,WRANGLER_SEND_METRICS:'false',CLOUDFLARE_API_TOKEN:'',CLOUDFLARE_ACCOUNT_ID:''},stdio:['ignore','pipe','pipe'],detached:true});
  worker.stdout.on('data',b=>{log+=b;});worker.stderr.on('data',b=>{log+=b;});
  const post=async(p,b)=>{const r=await fetch(origin+p,{method:'POST',headers:{authorization:'Bearer '+serverToken,'content-type':'application/json'},body:JSON.stringify(b),signal:AbortSignal.timeout(30000)});assert.equal(r.status,200,p+' '+r.status);return (await r.json());};
  const now=()=>Date.now(),call=(name,args,id)=>post('/invoke',{id:id??sha('mutation:'+args.callId),name,args,mutating:id===undefined,fingerprint:sha(canonical({name,args})),createdAt:now(),expiresAt:now()+60000}).then(r=>r.structuredContent);
  const action=(callId,content='x')=>call('commander_write_file',{device:'local',callId,path:'/x',content}),read=()=>call('commander_ping',{device:'local'},sha(crypto.randomUUID()));
  const t=p=>fetch(origin+'/test/'+p).then(r=>r.text()),times=id=>ran.filter(x=>x===id).length;
  class Local extends WebSocket{constructor(url,protocols){super(url.replace('wss://channel.example',origin.replace('http:','ws:')),protocols);sockets.push(this);}}
  try{
    for(let i=0;;i++){try{if((await fetch(origin+'/health',{signal:AbortSignal.timeout(1500)})).ok)break;}catch{}assert.ok(i<150,log);await delay(100);}
    agent=runChannelAgent({origin:'https://channel.example',token:agentToken,WebSocketImpl:Local,stopped:()=>stopping,log:v=>agentLog.push(v),
      executeJob:(job,upload)=>executeJournaledJob({job,stateDir:root+'/journal',upload,call:async(name,args)=>{ran.push(args.callId??name);await delay(args.content==='slow'?28000:args.content==='late'?58000:args.content==='left'?3000:20);return toolResult({state:'completed',content:args.content??null});}})});
    for(let i=0;!(await post('/status',{})).online;i++){assert.ok(i<100);await delay(50);}
    assert.equal((await action('before')).state,'completed');assert.equal((await post('/status',{})).storage,'ok');

    await t('refuse');
    assert.equal((await action('during','one')).content,'one');assert.equal((await read()).state,'completed');
    assert.equal((await post('/status',{})).storage,'daily-limit');assert.equal((await (await fetch(origin+'/health')).json()).storage,'daily-limit');
    assert.equal((await action('during','one')).content,'one');assert.equal((await post('/receipt',{id:sha('mutation:during')})).structuredContent.content,'one');
    assert.equal((await action('during','two')).code,'CALL_ID_CONFLICT');
    const many=await Promise.all(Array.from({length:30},(_,i)=>i%3?action('many-'+i,String(i)):read()));assert.ok(many.every(r=>r.state==='completed'));

    // Cloudflare puts a quiet object away, and its memory is gone. Only the journal on the computer knows now what has run.
    await t('put-away');
    const lost=(await post('/receipt',{id:sha('mutation:during')})).structuredContent;assert.equal(lost.state,'uncertain');assert.equal(lost.code,'RELAY_RECORDS_PAUSED');
    assert.equal((await action('during','one')).content,'one');assert.equal(times('during'),1,'the action ran once');
    await t('put-away');assert.equal((await action('during','two')).code,'CALL_ID_CONFLICT');
    assert.equal((await action('before')).state,'completed');assert.equal(times('before'),1);

    await t('work');await t('put-away');
    assert.equal((await action('during','one')).content,'one');assert.equal((await action('after')).state,'completed');assert.equal((await post('/status',{})).storage,'ok');
    for(const id of new Set(ran))if(id!=='commander_ping')assert.equal(times(id),1,id);
    assert.equal((await post('/status',{})).pending,0);assert.equal(sockets.length,1,'the connection never ended: '+agentLog);

    // Every call after a quiet moment used to look at the whole table. That is what used up the daily limit.
    await t('old-records');await post('/status',{});await t('rows');
    for(let i=0;i<20;i++){await t('put-away');assert.equal((await (i%2?action('quiet-'+i):read())).state,'completed');}
    const rows=JSON.parse(await t('rows'));assert.ok(rows.read<400,'rows read for 20 calls: '+rows.read);

    // The relay counts its rows, also over a pause, and leaves the database alone before Cloudflare stops everything. A new day starts again.
    const count=async()=>(await post('/status',{})).rowsToday,before=await count();assert.ok(before.written>40&&before.read>40,JSON.stringify(before));
    await t('put-away');const after=await count();assert.ok(after.written>=before.written&&after.read>=before.read,'the count survives: '+JSON.stringify([before,after]));
    await action('priced');assert.ok((await count()).written-after.written<=8,'an action costs few rows');const idle=(await count()).written;for(let i=0;i<5;i++)await read();assert.equal((await count()).written,idle,'a read writes nothing');
    await t('spend');assert.equal((await action('last-one')).state,'completed');assert.equal((await post('/status',{})).storage,'daily-limit');await t('rows');
    assert.equal((await action('from-memory')).state,'completed');assert.equal((await action('from-memory')).state,'completed');assert.equal(times('from-memory'),1);await t('put-away');assert.equal((await post('/status',{})).storage,'daily-limit','also after a pause');
    assert.equal((await action('from-memory')).state,'completed');assert.equal(times('from-memory'),1);assert.ok(JSON.parse(await t('rows')).read<=2,'the database is left alone');
    await t('tomorrow');assert.equal((await action('next-day')).state,'completed');assert.equal((await action('last-one')).state,'completed');assert.equal(times('last-one'),1,'admitted in the database, answered from memory, and still one effect');assert.equal((await post('/status',{})).storage,'ok');

    // The relay lets go after 25 seconds. A call that takes longer still comes back as one reply, also while others work.
    const client=createChannelClient({origin:'https://channel.example',token:serverToken,catalog,fetchImpl:(u,i)=>fetch(u.replace('https://channel.example',origin),i)});
    const slow=client.invoke('commander_write_file',{device:'local',callId:'slow',path:'/x',content:'slow'}),busy=Array.from({length:40},(_,i)=>action('beside-'+i));
    assert.ok((await Promise.all(busy)).every(r=>r.state==='completed'));assert.equal((await slow).structuredContent.state,'completed');assert.equal(times('slow'),1);
    // What takes longer than a chat can wait is answered as queued in time, and read later. It still runs once.
    const from=Date.now(),late=await client.invoke('commander_write_file',{device:'local',callId:'late',path:'/x',content:'late'});assert.equal(late.structuredContent.state,'queued');assert.ok(Date.now()-from>50000&&Date.now()-from<57500,String(Date.now()-from));
    await delay(5000);assert.equal((await client.receipt(sha('mutation:late'))).structuredContent.state,'completed');assert.equal(times('late'),1);
    const stop=new AbortController();setTimeout(()=>stop.abort(),300);const left=Date.now();assert.equal((await client.invoke('commander_write_file',{device:'local',callId:'left',path:'/x',content:'left'},stop.signal)).structuredContent.state,'uncertain');assert.ok(Date.now()-left<3000,'a chat that stops does not keep the relay busy');
  }catch(e){console.error(log.replaceAll(serverToken,'[token]').replaceAll(agentToken,'[token]').slice(-3000),agentLog);throw e;}
  finally{stopping=true;for(const s of sockets)s.close();try{process.kill(-worker.pid,'SIGKILL');}catch{}await Promise.race([agent,delay(5000)]);fs.rmSync(root,{recursive:true,force:true});}
});
