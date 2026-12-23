import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { paths as getPaths, ensureBase, loadConfig, loadDevices, saveConfig } from './config.mjs';
import { beginCall, prepareClaim, finishCall, defaultResources, isMutating, reconcileQuarantine, loadReceipt } from './receipts.mjs';
import { createDirectoryTool,moveFileTool,listDirectoryToolAsync as listDirectoryTool,findTextTool } from './files.mjs';
import {readDocument as readFileTool,readDocuments as readMultipleFilesTool,writeDocument as writeFileTool,documentInfo as getFileInfoTool,editDocument as editBlockTool,writePdf} from './document-files.mjs';
import {startSearchTool,getSearchResultsTool,stopSearchTool,listSearchesTool} from './search.mjs';
import { startProcessTool,readProcessOutputWithWait,interactProcessTool,terminateProcessTool,listSessionsTool,listProcessesTool,killProcessTool,prepareNodeRuntime,prepareProcessRuntime,effectiveBlockedCommands } from './process.mjs';
import { agentBatchStartTool,agentBatchStatusTool,agentBatchCollectTool,agentBatchSendTool,agentBatchCancelTool,agentBatchListTool } from './agents.mjs';
import {jobStatusTool,listJobsTool,cancelJobTool} from './agent-jobs.mjs';
import { browserCommandTool,browserStatus } from './browser.mjs';
import { EgoBridge,EgoError } from './ego-bridge.mjs';
import { runBrowserJob,browserJobStatus } from './browser-jobs.mjs';
import { listDevices,remoteCall,pairAdd,pairRemove } from './remote.mjs';
import {look as computerLook,act as computerAct} from './computer.mjs';
import { nowIso, randomId, writeJson, sleep } from './util.mjs';
import { performance } from 'node:perf_hooks';
import packageInfo from '../package.json' with { type:'json' };

export const VERSION=packageInfo.version;
export const TOOL_NAMES=['get_config','set_config_value','read_file','read_multiple_files','write_file','write_pdf','create_directory','list_directory','move_file','get_file_info','edit_block','start_search','get_more_search_results','stop_search','list_searches','find_text','start_process','read_process_output','interact_with_process','force_terminate','list_sessions','list_processes','kill_process','browser_agent','browser_agent_health','browser_command','computer_look','computer_act','get_usage_stats','get_recent_tool_calls','ping','agent_batch_start','agent_batch_status','agent_batch_collect','agent_batch_send','agent_batch_cancel','agent_batch_list','agent_job_status','agent_job_list','agent_job_cancel'];
const CONFIG_KEYS=['allowedDirectories','browserCommand','outputLimitBytes','blockedCommands','defaultShell'];
function processPolicy(config){
  const node=prepareNodeRuntime(),python=prepareProcessRuntime();
  return {blockedCommands:effectiveBlockedCommands(config),defaultShell:config.defaultShell||process.env.SHELL||'/bin/bash',
    nodeExecutable:node.executable??null,nodeVersion:node.version??null,pythonExecutable:python.executable??null,
    ...(node.available?{}:{nodeUnavailable:node.reason}),...(python.available?{}:{pythonUnavailable:python.reason})};
}

function audit(P,event){fs.appendFileSync(P.auditLog,JSON.stringify({at:nowIso(),...event})+'\n',{mode:0o600});}
function recentCalls(P,max=50){
  try{
    const fd=fs.openSync(P.auditLog,'r');
    try{
      const size=fs.fstatSync(fd).size;
      if(!size)return [];
      // Read from the tail instead of slurping multi-MB audit logs.
      const limit=Math.max(1,Number(max)||50);
      let chunkBytes=Math.min(size,Math.max(65536,limit*512));
      for(;;){
        const start=Math.max(0,size-chunkBytes);
        const buf=Buffer.alloc(size-start);
        let read=0;
        while(read<buf.length){const n=fs.readSync(fd,buf,read,buf.length-read,start+read);if(!n)break;read+=n;}
        let text=buf.subarray(0,read).toString('utf8');
        if(start>0){const nl=text.indexOf('\n');text=nl>=0?text.slice(nl+1):'';}
        const lines=text.trim().split('\n').filter(Boolean);
        if(lines.length>=limit||start===0)return lines.slice(-limit).map(x=>JSON.parse(x));
        chunkBytes=Math.min(size,chunkBytes*4);
      }
    }finally{fs.closeSync(fd);}
  }catch{return []}
}
function usage(P){const events=recentCalls(P,100000);const byTool={};for(const e of events){if(e.tool)byTool[e.tool]=(byTool[e.tool]||0)+1}return {calls:events.filter(e=>e.event==='call-finished').length,byTool};}

async function executeLocal(tool,args,ctx){const {P,config}=ctx; switch(tool){
  case 'get_config': return {version:VERSION,hostname:os.hostname(),platform:process.platform,arch:process.arch,node:process.version,config,processPolicy:processPolicy(config),devices:listDevices(P),browser:browserStatus(config),browserAgent:{defaultBackend:'ego-lite',executableAvailable:new EgoBridge().available},paths:{configRoot:P.configRoot,stateRoot:P.stateRoot,dataRoot:P.dataRoot}};
  case 'set_config_value': {
    if(!CONFIG_KEYS.includes(args.key)) throw new Error(`unsupported config key: ${args.key}`);
    if(args.key==='blockedCommands'&&!(Array.isArray(args.value)&&args.value.every(v=>typeof v==='string'&&v.trim())))throw new Error('blockedCommands must be an array of command names');
    if(args.key==='defaultShell'&&args.value!==null){if(typeof args.value!=='string'||!path.isAbsolute(args.value))throw new Error('defaultShell must be an absolute executable path or null');fs.accessSync(args.value,fs.constants.X_OK);}
    const c={...config,[args.key]:args.value}; saveConfig(c,P); return {key:args.key,value:args.value};
  }
  case 'ping': return {pong:true,at:nowIso(),pid:process.pid,uptimeMs:Math.round(process.uptime()*1000),version:VERSION};
  case 'read_file': return readFileTool(args,config);
  case 'read_multiple_files': return readMultipleFilesTool(args,config);
  case 'write_file': return writeFileTool(args,config);
  case 'write_pdf': return writePdf(args,config);
  case 'create_directory': return createDirectoryTool(args,config);
  case 'list_directory': return listDirectoryTool(args,config);
  case 'move_file': return moveFileTool(args,config);
  case 'get_file_info': return getFileInfoTool(args,config);
  case 'edit_block': return editBlockTool(args,config);
  case 'start_search': return startSearchTool(args,P,config);
  case 'get_more_search_results': return getSearchResultsTool(args,P);
  case 'stop_search': return stopSearchTool(args,P);
  case 'list_searches': return listSearchesTool(args,P);
  case 'find_text': return findTextTool(args,config);
  case 'start_process': return await startProcessTool({...args,defaultShell:config.defaultShell,blockedCommands:effectiveBlockedCommands(config)},P,ctx.settled);
  case 'read_process_output': return await readProcessOutputWithWait(args,P);
  case 'interact_with_process': return await interactProcessTool(args,P);
  case 'force_terminate': return await terminateProcessTool(args,P);
  case 'list_sessions': return listSessionsTool(args,P);
  case 'list_processes': return listProcessesTool();
  case 'kill_process': return killProcessTool(args);
  case 'browser_command': return browserCommandTool(args,config);
  case 'computer_look': return computerLook(args,P);
  case 'computer_act': return computerAct(args,P,config);
  case 'browser_agent_health': return {...await new EgoBridge().health(),nativeFallback:browserStatus(config),durableSessions:browserJobStatus(P,args)};
  case 'browser_agent': {
    if(args.workflow||args.steps)return runBrowserJob(args,P);
    if(!((typeof args.goal==='string'&&args.goal.trim()&&args.goal.length<=200)||(Number.isInteger(args.goal)&&args.goal>0))||typeof args.script!=='string'||!args.script.trim()||args.script.length>65536)throw new EgoError('INVALID_BROWSER_AGENT_ARGUMENTS');
    const timeout=Number(args.timeout_ms??60000);if(!Number.isInteger(timeout)||timeout<1000||timeout>300000)throw new EgoError('INVALID_BROWSER_TIMEOUT');
    const result=await new EgoBridge().run({...args,timeout_ms:timeout});
    // A script finishing is not the requested application-level outcome. The
    // recovered script interface must explicitly return its observed verification.
    if(result.result?.ok!==true||result.result?.verified!==true)throw new EgoError('BROWSER_POSTCONDITION_NOT_VERIFIED',{dispatched:true,uncertain:true});
    return {...result,verified:true,verification:'caller-specified application postcondition',backendRequested:'ego-lite',backendChosen:'ego-lite',fallbackReason:null};
  }
  case 'agent_batch_start': return await agentBatchStartTool(args,P,config);
  case 'agent_batch_status': return agentBatchStatusTool(args,P);
  case 'agent_batch_collect': return agentBatchCollectTool(args,P);
  case 'agent_batch_send': return await agentBatchSendTool(args,P);
  case 'agent_batch_cancel': return await agentBatchCancelTool(args,P);
  case 'agent_batch_list': return agentBatchListTool(args,P);
  case 'agent_job_start': throw Object.assign(new Error('CODEX_EXECUTION_REMOVED: Chat must drive Commander directly; no model executor is provided'),{code:'CODEX_EXECUTION_REMOVED',dispatched:false});
  case 'agent_job_status': return jobStatusTool(args,P);
  case 'agent_job_list': return listJobsTool(args,P);
  case 'agent_job_cancel': return cancelJobTool(args,P);
  case 'get_recent_tool_calls': return {calls:recentCalls(P,Number(args.maxResults||50))};
  case 'get_usage_stats': return usage(P);
  default: throw new Error(`unknown tool: ${tool}`);
}}

// Calls that wait for the same file or process go on as soon as it is free, the longest waiting first. Calls of other programs are looked for every 50 ms.
let waiting=[];
const nextEnd=ms=>new Promise(resolve=>{const t=setTimeout(resolve,ms);waiting.push(()=>{clearTimeout(t);resolve();});});
const ended=()=>{const w=waiting;waiting=[];for(const f of w)f();};
export async function callTool({target='local',tool,args={},callId=randomId('call'),resources=[],timeoutMs=120000},P=getPaths()){
  ensureBase(P);
  if(target!=='local') return remoteCall({device:target,tool,args,callId,resources,timeoutMs},P);
  const config=loadConfig(P); const rs=[...defaultResources(tool,args),...(resources||[])]; const mutating=isMutating(tool,args);
  const intent={target,tool,args,resources:rs}; let start;
  const admissionDeadline=performance.now()+Math.max(0,Math.min(300000,Number(timeoutMs)||0));
  let prepared;
  for(;;){
    try{
      prepared??=await prepareClaim({callId,intent,resources:rs,mutating},P);
      const metadataBudget=Math.min(5000,Math.max(0,Math.floor(admissionDeadline-performance.now())));
      start=beginCall({callId,intent,resources:rs,mutating},P,{timeoutMs:metadataBudget},prepared);break;
    }catch(e){
      if(['RESOURCE_BUSY','STATE_BUSY'].includes(e.code)&&performance.now()<admissionDeadline){const ms=Math.min(50,Math.max(1,admissionDeadline-performance.now()));await(e.code==='RESOURCE_BUSY'?nextEnd(ms):sleep(ms));continue}
      prepared?.discard();return {callId,state:'failed',reason:e.message,code:e.code||null,dispatched:false,result:null};
    }
  }
  if(start.replay){prepared.discard();return start.receipt;}
  // The claim must be on the disk before the action. A command can use this moment to prepare its own launch.
  const settled=prepared.settled();settled.catch(()=>{});
  let auditRecorded=true;
  const record=event=>{try{audit(P,event)}catch{auditRecorded=false}};
  record({event:'call-started',callId,tool,resources:rs});
  let outcome;
  // This catch handles execution only. It must never consume a receipt-storage
  // error and turn a completed effect into a failed effect (or execute it again).
  try{if(tool!=='start_process')await settled.catch(e=>{throw Object.assign(e,{dispatched:false})});outcome={state:'completed',result:await executeLocal(tool,args,{P,config,timeoutMs,settled})}}
  catch(e){
    const uncertain=mutating && (e.uncertain===true || e.mayHaveLateEffects===true || e.executionStopped===false || (e.dispatched!==false&&/timeout|socket|EIO|ECONN|closed|unknown/i.test(String(e.message))));
    outcome={state:uncertain?'uncertain':'failed',result:null,reason:e.message};
  }
  let receipt;
  try{receipt=finishCall(start.receipt,outcome,P);ended()}
  catch(e){
    // A running claim blocks reuse; a partially written terminal receipt may
    // also exist. Recovery settles the authoritative record. Do not claim
    // either that terminal persistence succeeded or that it never happened.
    receipt={callId,intentHash:start.receipt.intentHash,state:'uncertain',startedAt:start.receipt.startedAt,
      mutating,resources:rs,result:null,reason:'Action returned, but terminal receipt finalization was not confirmed; reconcile before any new mutation',
      code:'RECEIPT_FINALIZATION_PENDING',metadataCode:e.code||null,dispatched:true,
      uncertain:true,receiptFinalizationPending:true,receiptPersisted:null};
  }
  record({event:receipt.receiptFinalizationPending?'call-finalization-pending':'call-finished',callId,tool,state:receipt.state});
  return auditRecorded?receipt:{...receipt,auditRecorded:false};
}

// These MCP observations have no caller-supplied intent ID or external effect.
// They must see current state, not create/replay a durable mutation receipt.
// Keep an explicit small allowlist: being absent from MUTATING is insufficient.
const REPEATABLE_OBSERVATIONS=new Set(['computer_look','get_config','read_multiple_files','list_directory','get_file_info','get_more_search_results','list_searches','list_sessions','list_processes','get_usage_stats','get_recent_tool_calls','ping','agent_batch_list','read_file','read_process_output','agent_batch_collect','agent_job_status','agent_job_list']);
export async function observeLocalTool({tool,args={}},P=getPaths()){
  if(!REPEATABLE_OBSERVATIONS.has(tool))throw Object.assign(new Error('tool requires durable call admission'),{code:'OBSERVATION_TOOL_NOT_ALLOWED'});
  const startedAt=nowIso();
  let outcome;
  try{outcome={state:'completed',result:await executeLocal(tool,args,{P,config:loadConfig(P)})};}
  catch(e){outcome={state:'failed',result:null,reason:e.message,code:e.code||null};}
  let auditRecorded=true;
  try{audit(P,{event:'observation-finished',tool,state:outcome.state});}catch{auditRecorded=false;}
  return {...outcome,startedAt,finishedAt:nowIso(),observation:true,receiptPersisted:false,auditRecorded};
}

export function reconcile({callId,resources=[]},P=getPaths()){const changed=reconcileQuarantine({callId,resources},P);return {changed,receipt:callId?loadReceipt(callId,P):null};}
export function pairAddCommand(opts,P=getPaths()){ensureBase(P);return pairAdd(opts,P)}
export function pairRemoveCommand(name,P=getPaths()){ensureBase(P);return pairRemove(name,P)}
export function devicesCommand(P=getPaths()){ensureBase(P);return listDevices(P)}
