/**
 * One workload through the real Worker (local workerd), the real outbound agent code and the real MCP server of a checkout.
 *   node scripts/compare-release.mjs /path/to/checkout
 * Counts what an agent pays: calls, characters it has to read, and time. Everything is local and temporary.
 */
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import net from 'node:net';import crypto from 'node:crypto';
import {spawn} from 'node:child_process';import {pathToFileURL} from 'node:url';import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

const checkout=path.resolve(process.argv[2]||'.'),load=p=>import(pathToFileURL(path.join(checkout,p)));
const {runChannelAgent}=await load('connector/channel-agent.mjs'),{executeJournaledJob}=await load('connector/journal.mjs'),{canonical}=await load('connector/queue.mjs');
const present=(await load('runtime/app/src/present.mjs').catch(()=>({}))).presentResponse,catalog=JSON.parse(fs.readFileSync(path.join(checkout,'connector/catalog.json')));
const sha=x=>crypto.createHash('sha256').update(x).digest('hex'),better=!!present;
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'nc-compare-')));fs.mkdirSync(root+'/journal');fs.mkdirSync(root+'/work');
const l=net.createServer();await new Promise(r=>l.listen(0,'127.0.0.1',r));const port=l.address().port;await new Promise(r=>l.close(r));
const origin='http://127.0.0.1:'+port,token=crypto.randomBytes(32).toString('hex'),agentToken=crypto.randomBytes(32).toString('hex');
const worker=spawn(process.execPath,[path.resolve('node_modules/wrangler/bin/wrangler.js'),'dev','--local','--ip','127.0.0.1','--port',String(port),'--config',path.join(process.env.WORKER_FROM?path.resolve(process.env.WORKER_FROM):checkout,'connector/channel/wrangler.jsonc'),'--persist-to',root+'/cloud','--var','SERVER_TOKEN:'+token,'--var','AGENT_TOKEN:'+agentToken],
  {env:{...process.env,WRANGLER_SEND_METRICS:'false',CLOUDFLARE_API_TOKEN:''},stdio:'ignore',detached:true});
for(let i=0;i<150;i++){try{if((await fetch(origin+'/health')).ok)break;}catch{}await delay(100);}
const local=new Client({name:'compare',version:'1'});
const t0=Date.now();
await local.connect(new StdioClientTransport({command:process.execPath,args:[path.join(checkout,'src/server.mjs')],stderr:'ignore',env:{...process.env,NAVISH_RESULT_FORMAT:'structured',NAVISH_CONFIG_DIR:root+'/c',NAVISH_STATE_DIR:root+'/s',NAVISH_DATA_DIR:root+'/d'}}));
const startMs=Date.now()-t0,stop=new AbortController();
class Socket extends WebSocket{constructor(u,p){super(u.replace('wss://relay.example',origin.replace('http:','ws:')),p);}}
runChannelAgent({origin:'https://relay.example',token:agentToken,WebSocketImpl:Socket,stopped:()=>stop.signal.aborted,signal:stop.signal,log:()=>{},...(better?{present}:{}),
  executeJob:(job,upload)=>executeJournaledJob({job,stateDir:root+'/journal',call:(name,args)=>local.callTool({name,arguments:args}),upload})});
const post=async(p,b)=>(await fetch(origin+p,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(b)})).json();
for(let i=0;i<100&&!(await post('/status',{})).online;i++)await delay(50);

const think=3000;
let n=0,calls=0,read=0,wire=0;
const readOnly=new Set(catalog.tools.filter(t=>t.annotations?.readOnlyHint).map(t=>t.name));
async function call(name,args){
  const tool='commander_'+name,mutating=!readOnly.has(tool);
  if(mutating)args={callId:'c'+(++n),...args};
  if(!better)args={device:'local',...args};
  const now=Date.now(),id=mutating?sha('mutation:'+args.callId):sha(crypto.randomUUID());
  const r=await post('/invoke',{id,name:tool,args,mutating,fingerprint:sha(canonical({name:tool,args})),createdAt:now,expiresAt:now+600000});
  calls++;read+=r.content?.[0]?.text?.length??0;wire+=JSON.stringify(r).length;
  const text=r.content[0].text,value=r.structuredContent??null;
  return {r,text,running:value?value.operationState==='running':/^\{"state":"(running|launching)"/.test(text)};
}
/** An agent that runs one command and waits for its end with the defaults it is given. */
async function command(cmd){
  const id='s'+(++n),t=Date.now();
  let x=await call('start_process',better?{command:cmd,cwd:root+'/work',sessionId:id}:{command:cmd,cwd:root+'/work',sessionId:id,timeout_ms:5000});
  // A model needs a few seconds between two calls. It continues where the last reply ended.
  let offset=0;
  while(x.running){
    await delay(think);
    if(!better)offset=x.r.structuredContent.result.nextOffset;
    x=await call('process_output',better?{sessionId:id}:{sessionId:id,wait_ms:10000,offset});
  }
  return Date.now()-t;
}
const out={version:catalog.version,startMs,toolListChars:JSON.stringify(catalog.tools).length};
async function measure(name,fn){if(process.env.TRACE)console.error(name);calls=read=wire=0;const t=Date.now();const extra=await fn();out[name]={calls,charsRead:read,charsSent:wire,ms:Date.now()-t,...extra};}
fs.writeFileSync(root+'/work/code.py',Array.from({length:300},(_,i)=>`def f${i}(x):\n    return "value %d" % (x + ${i})`).join('\n'));
await measure('tenShortCommands',async()=>{for(let i=0;i<10;i++)await command('ls -la; echo "done '+i+'"');});
await measure('longTestRun',()=>command('for i in $(seq 1 40); do echo "test_$i PASSED"; sleep 0.4; done'));
await measure('colouredProgress',()=>command(`python3 -c "
import sys,time
for i in range(200): sys.stdout.write('\\r\\033[32m%3d%%\\033[0m loss 0.%03d'%(i//2,i)); sys.stdout.flush()
print()"`));
await measure('readFile',async()=>{let offset=0;for(;;){const x=await call('read_file',{path:root+'/work/code.py',offset});
  const next=better?JSON.parse(x.text.split('\n',1)[0]).nextOffset:x.r.structuredContent.result.nextOffset;if(!next)break;offset=next;}});
await measure('searchText',async()=>{
  let x=await call('start_search',{path:root+'/work',pattern:'value %d',searchType:'content',contextLines:1,...(better?{}:{sessionId:'q',callId:'q'})});
  if(better)for(let h;(h=JSON.parse(x.text.split('\n',1)[0])).nextOffset;)x=await call('get_more_search_results',{sessionId:h.sessionId,offset:h.nextOffset});
  else for(let v=x.r.structuredContent.result;v.hasMore;v=x.r.structuredContent.result)x=await call('get_more_search_results',{sessionId:'q',offset:v.nextOffset});
});
await measure('listFolder',async()=>{for(let i=0;i<60;i++)fs.writeFileSync(root+`/work/file_${i}.txt`,'x');await call('list_directory',{path:root+'/work'});});
await measure('eightAgentsAtOnce',async()=>{
  const slow=Array.from({length:8},()=>command('sleep 3; echo ok'));await delay(300);
  const t=Date.now();await Promise.all(Array.from({length:8},()=>call('read_file',{path:root+'/work/file_1.txt'})));const readMs=Date.now()-t;
  await Promise.all(slow);return {smallReadsMs:readMs};
});
console.log(JSON.stringify(out));
stop.abort();await local.close();try{process.kill(-worker.pid,'SIGTERM');}catch{}await delay(500);fs.rmSync(root,{recursive:true,force:true});process.exit(0);
