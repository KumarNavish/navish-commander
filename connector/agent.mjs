#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {executeJournaledJob} from './journal.mjs';
import {runChannelAgent} from './channel-agent.mjs';
import {boundResultEnvelope} from './result-envelope.mjs';
import {acquireBridgeLock} from '../runtime/app/src/control-lock.mjs';
import {closeStateTransactions} from '../runtime/app/src/state-lock.mjs';
import catalog from './catalog.json' with {type:'json'};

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
    const t=new OwnedStdioTransport({command:process.execPath,args:[config.server],env:process.env,stderr:'pipe'});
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
async function request(endpoint,data,signal){
  const r=await fetch(config.origin+endpoint,{method:data?'POST':'GET',headers:{authorization:'Bearer '+config.agentToken,...(data?{'content-type':'application/json'}:{})},
    ...(data?{body:JSON.stringify(data)}:{}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000)});
  if(!r.ok)throw Error('RELAY_HTTP_'+r.status);
  return r.json();
}
const executeJob=(job,upload=result=>request('/agent/result',boundResultEnvelope(result,262144)))=>{
  const tool=catalog.tools.find(t=>t.name===job.name);
  if(!tool)throw Error('UNKNOWN_JOB_TOOL');
  // Recovery semantics come from the installed catalog, never a relay flag.
  return executeJournaledJob({job:{...job,mutating:tool.annotations?.readOnlyHint!==true},stateDir:config.stateDir,
    call:async(name,args)=>(await localServer()).callTool({name,arguments:args},undefined,{timeout:120000}),upload});
};
let heartbeat=0,backoff=1000;
try{
  await localServer();
  if(config.channelOrigin)await runChannelAgent({origin:config.channelOrigin,token:config.agentToken,executeJob,stopped,signal:shutdown.signal});
  else while(!stopped()){
    try{
      if(Date.now()-heartbeat>60000){await request('/agent/heartbeat',{},shutdown.signal);heartbeat=Date.now();}
      if(inflight.size>=4){await Promise.race(inflight.values());continue;}
      const {jobs}=await request('/agent/poll',undefined,shutdown.signal);
      for(const job of jobs??[]){
        if(stopped())break;
        if(inflight.has(job.id)||inflight.size>=4)continue;
        const p=executeJob(job).catch(e=>console.error(JSON.stringify({event:'job-not-acknowledged',id:job.id,code:e.message}))).finally(()=>inflight.delete(job.id));
        inflight.set(job.id,p);
      }
      backoff=1000;
      // An already-running pending job must not create a tight network loop.
      if(jobs?.length)await sleep(500);
    }catch(e){if(stopped())break;console.error(JSON.stringify({event:'relay-unavailable',code:e.message,retryInMs:backoff}));await sleep(backoff);backoff=Math.min(backoff*2,60000);}
  }
  await Promise.allSettled(inflight.values());
}catch(error){if(!stopped()||error.message!=='AGENT_STOPPED')throw error;}
finally{try{await client?.close();}catch{}release();closeStateTransactions();}
