#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {askOwner} from './ask-owner.mjs';
import {executeJournaledJob,compactJournal,recorded} from './journal.mjs';
import {toolResult} from './queue.mjs';
import {runChannelAgent,DEFAULT_CHANNEL_MAX_INFLIGHT,MAX_CHANNEL_INFLIGHT_LIMIT} from './channel-agent.mjs';
import {boundResultEnvelope} from './result-envelope.mjs';
import {presentResponse} from '../runtime/app/src/present.mjs';
import {acquireBridgeLock} from '../runtime/app/src/control-lock.mjs';
import {closeStateTransactions} from '../runtime/app/src/state-lock.mjs';
import shipped from './catalog.json' with {type:'json'};

// The installed server says which tools there are. The shipped list only helps until it has answered.
let TOOLS=new Map(shipped.tools.map(t=>[t.name,t]));

// Dying silently is the one failure the operator cannot diagnose. Record it,
// then exit so launchd restarts a clean process rather than continuing on
// unknown state; the disk journal still owns whatever was in flight.
for(const event of ['unhandledRejection','uncaughtException'])
  process.on(event,e=>{try{console.error(JSON.stringify({event,code:e?.message??String(e)}));}catch{}process.exit(1);});
const config=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
if(!/^https:\/\/[^/]+$/.test(config.origin)||!config.agentToken||!path.isAbsolute(config.stateDir)||!path.isAbsolute(config.server))throw Error('INVALID_AGENT_CONFIG');
fs.mkdirSync(config.stateDir,{recursive:true,mode:0o700});
const release=acquireBridgeLock({stateRoot:config.stateDir});
const inflight=new Map(),shutdown=new AbortController();
const stopped=()=>shutdown.signal.aborted;
const stop=()=>shutdown.abort();
process.on('SIGTERM',stop);process.on('SIGINT',stop);
async function sleep(ms){
  try{await delay(ms,undefined,{signal:shutdown.signal});}
  catch(error){if(error.name!=='AbortError')throw error;}
}
class OwnedStdioTransport extends StdioClientTransport {
  close(){return this.closing??=super.close();}
}
// A slow start, or a stdio child that dies later, must not end the agent and
// must not leave it holding the channel open against a server it can no longer
// reach. Reconnect instead, single-flight so concurrent jobs never race up
// competing servers against the same state directory.
let client=null,connecting=null;
async function openLocalServer(){
  for(let backoff=1000;!stopped();backoff=Math.min(backoff*2,60000)){
    const c=new Client({name:'navish-private-connector-agent',version:'1.0.0'});
    const t=new OwnedStdioTransport({command:process.execPath,args:[config.server],env:{...process.env,NAVISH_RESULT_FORMAT:'structured'},stderr:'pipe'});
    t.stderr?.resume();
    try{
      await c.connect(t,{timeout:120000,signal:shutdown.signal});
      c.onclose=()=>{if(client===c)client=null;};
      console.error(JSON.stringify({event:'local-server-ready',runtimeVersion:c.getServerVersion()?.version??null}));
      return c;
    }
    catch(e){
      try{await t.close();}catch{}
      if(stopped())break;
      console.error(JSON.stringify({event:'local-server-unavailable',code:e.message,retryInMs:backoff}));
      await sleep(backoff);
    }
  }
  throw Error('AGENT_STOPPED');
}
function localServer(){
  if(client)return Promise.resolve(client);
  connecting??=openLocalServer().then(c=>{client=c;connecting=null;return c;},e=>{connecting=null;throw e;});
  return connecting;
}
/** Tools, version and instructions of the server on this computer. Every hosted front door shows exactly this. */
async function liveCatalog(){
  const c=await localServer(),{tools}=await c.listTools();TOOLS=new Map(tools.map(t=>[t.name,t]));
  return {version:c.getServerVersion()?.version??shipped.version,instructions:c.getInstructions()?.slice(0,4000),tools};
}
async function request(endpoint,data,signal){
  const r=await fetch(config.origin+endpoint,{method:data?'POST':'GET',headers:{authorization:'Bearer '+config.agentToken,...(data?{'content-type':'application/json'}:{})},
    ...(data?{body:JSON.stringify(data)}:{}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000)});
  if(!r.ok)throw Error('RELAY_HTTP_'+r.status);
  return r.json();
}
const parsedMaxInflight=Number(config.maxInflight??process.env.NAVISH_CONNECTOR_MAX_INFLIGHT??DEFAULT_CHANNEL_MAX_INFLIGHT);
const maxInflight=Number.isInteger(parsedMaxInflight)?Math.min(Math.max(1,parsedMaxInflight),MAX_CHANNEL_INFLIGHT_LIMIT):DEFAULT_CHANNEL_MAX_INFLIGHT;
const reservedReadSlots=maxInflight>=8?Math.min(4,Math.floor(maxInflight/4)):0;
const maxMutatingCalls=maxInflight-reservedReadSlots;

// Bounded read-priority JSON-RPC scheduler over the pipelined stdio transport:
// fast read-only calls bypass queued mutations and never block behind slow
// mutating calls, while keeping total in-flight local calls bounded.
let activeCalls=0,activeMutations=0;
const readWaiters=[],mutationWaiters=[];
function pumpCallWaiters(){
  while(activeCalls<maxInflight&&readWaiters.length){
    activeCalls++;
    readWaiters.shift()();
  }
  while(activeCalls<maxInflight&&activeMutations<maxMutatingCalls&&mutationWaiters.length){
    activeCalls++;
    activeMutations++;
    mutationWaiters.shift()();
  }
}
async function scheduleLocalCall(mutating,fn){
  if(!mutating){
    if(activeCalls>=maxInflight)await new Promise(resolve=>readWaiters.push(resolve));
    else activeCalls++;
  }else{
    if(activeCalls>=maxInflight||activeMutations>=maxMutatingCalls)await new Promise(resolve=>mutationWaiters.push(resolve));
    else{activeCalls++;activeMutations++;}
  }
  try{return await fn();}
  finally{
    activeCalls--;
    if(mutating)activeMutations--;
    pumpCallWaiters();
  }
}

const executeJob=(job,upload=result=>request('/agent/result',boundResultEnvelope(result,262144,presentResponse)))=>{
  const tool=TOOLS.get(job.name);
  if(!tool)return upload({id:job.id,fingerprint:job.fingerprint,response:toolResult({state:'failed',code:'UNKNOWN_TOOL',dispatched:false,retrySafe:false,operationId:job.id},true)});
  const mutating=tool.annotations?.readOnlyHint!==true;
  // Recovery semantics come from the installed catalog, never a relay flag.
  return executeJournaledJob({job:{...job,mutating},stateDir:config.stateDir,
    call:(name,args)=>scheduleLocalCall(mutating,async()=>(await localServer()).callTool({name,arguments:args},undefined,{timeout:240000})),upload});
};
// One call can arrive over both ways. The second one waits for the first, and then the journal has the reply.
const executing=new Map();
const executeOnce=(job,upload)=>{
  const run=Promise.resolve(executing.get(job.id)).catch(()=>{}).then(()=>executeJob(job,upload));
  executing.set(job.id,run);run.catch(()=>{}).finally(()=>{if(executing.get(job.id)===run)executing.delete(job.id);});return run;
};
// Periodic background compaction of expired/oversized completed read-only
// journal entries (never touches active, queued, mutating, or uncertain records).
const compact=()=>{
  if(stopped())return;
  compactJournal({stateDir:config.stateDir}).then(summary=>{
    if(summary.removed||summary.compressed)console.error(JSON.stringify({event:'journal-compacted',...summary}));
  }).catch(()=>{});
};
const compactionTimer=setInterval(compact,60*60*1000);
compactionTimer.unref?.();
setTimeout(compact,5*60*1000).unref();

/**
 * The way through the front door: ask it for work again and again. It is the only way without a channel, and otherwise the standby
 * for the time in which the relay does not run. `wanted` says when.
 */
async function pollFrontDoor(wanted=()=>true){
  let heartbeat=0,backoff=1000,on=false,seen=new Set();
  while(!stopped()){
    if(!wanted()){if(on)console.error(JSON.stringify({event:'standby-ended'}));on=false;heartbeat=0;await sleep(3000);continue;}
    try{
      // The first sign of life has to arrive before anything else; the later ones hold nobody up.
      if(Date.now()-heartbeat>60000){const first=!heartbeat,beat=request('/agent/heartbeat',{},shutdown.signal);heartbeat=Date.now();if(first)await beat;else beat.catch(()=>{heartbeat=1;});}
      if(inflight.size>=maxInflight){await Promise.race(inflight.values());continue;}
      const {jobs}=await request('/agent/poll'+(inflight.size?'?busy='+[...inflight.keys()].map(id=>id.slice(0,16)).join(','):''),undefined,shutdown.signal);
      if(!on){on=true;if(config.channelOrigin)console.error(JSON.stringify({event:'standby-ready'}));}
      for(const job of jobs??[]){
        if(stopped())break;
        if(inflight.has(job.id)||inflight.size>=maxInflight)continue;
        const p=executeOnce(job).catch(e=>console.error(JSON.stringify({event:'job-not-acknowledged',id:job.id,code:e.message}))).finally(()=>inflight.delete(job.id));
        inflight.set(job.id,p);
      }
      backoff=1000;
      // Jobs that run are named in the next question, so there is no pause here. Only an older front door sends them again.
      if(jobs?.length&&jobs.every(j=>seen.has(j.id)))await sleep(500);
      seen=new Set(jobs?.map(j=>j.id));
    }catch(e){if(stopped())break;console.error(JSON.stringify({event:'relay-unavailable',code:e.message,retryInMs:backoff}));await sleep(backoff);backoff=Math.min(backoff*2,60000);}
  }
}
/** Standby from five seconds after the channel was lost until some minutes after it came back, so that no call stays behind there. */
function standby({now=Date.now,lost=5000,after=200000}={}){
  let up=0,down=now(),last=-Infinity;
  return {onState:v=>{if(v)up=now();else{if(up&&now()-up>20000)down=now();up=0;}},
    wanted:()=>{if(!(up&&now()-up>2000)&&now()-down>lost)last=now();return now()-last<after;}};
}
try{
  await localServer();
  if(config.channelOrigin){
    const other=standby();
    await Promise.all([runChannelAgent({origin:config.channelOrigin,token:config.agentToken,executeJob:executeOnce,stopped,signal:shutdown.signal,maxInflight,present:presentResponse,catalog:liveCatalog,approve:askOwner,receipt:id=>recorded(config.stateDir,id),onState:other.onState}),
      config.origin===config.channelOrigin?null:pollFrontDoor(other.wanted)]);
  }else await pollFrontDoor();
  await Promise.allSettled(inflight.values());
}catch(error){if(!stopped()||error.message!=='AGENT_STOPPED')throw error;}
finally{clearInterval(compactionTimer);try{await client?.close();}catch{}release();closeStateTransactions();}
