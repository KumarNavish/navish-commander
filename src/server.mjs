#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { VERSION, callTool, devicesCommand, observeLocalTool, reconcile } from '../runtime/app/src/core.mjs';
import { ensureBase, paths } from '../runtime/app/src/config.mjs';
import { loadReceipt, recoverRunningReceipts } from '../runtime/app/src/receipts.mjs';
import { closeStateTransactions } from '../runtime/app/src/state-lock.mjs';
import { inspectProcessSession, prepareProcessRuntime, prepareNodeRuntime } from '../runtime/app/src/process.mjs';
import { warmDocumentEngines } from '../runtime/app/src/document-files.mjs';
import { missingPathHint } from '../runtime/app/src/files.mjs';
import { presentText } from '../runtime/app/src/present.mjs';
import os from 'node:os';
import crypto from 'node:crypto';

const P = ensureBase(paths());
// Resolve plain Node runtime cheaply at startup; defer Python discovery until
// a PTY worker or device/config inspection requests it so cold MCP startup
// avoids spawning python3 synchronously.
let pythonRuntime=null;
const getPythonRuntime=()=>pythonRuntime||(pythonRuntime=prepareProcessRuntime());
const nodeRuntime=prepareNodeRuntime();
// A cloud chat pays a whole turn for every call, some seconds and many tokens, so a long wait is better than several short ones.
// The front door on Netlify ends every request after 60 seconds (measured), and many MCP clients do the same.
// A longer wish is allowed, but the reply comes in time and says that the work goes on.
const LONG=50000,waitFor=text=>z.number().int().min(0).max(3600000).describe(text),inTime=ms=>Math.min(ms,LONG);
const id = z.string().min(1).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const absolutePath = z.string().min(1).max(4096).regex(/^(?:\/|~(?:\/|$))/,'Use an absolute path, or ~/ for the home folder');
const device = z.string().min(1).max(120).default('local');
const mutation = {device, callId:id.describe('New ID per action. Repeat one only after a lost reply; it never runs twice.')};
// Programs that parse results (the hosted agent, the tests) ask for JSON. Models get short text.
// Programs that open a page by themselves (gh, development servers) use ego lite too, unless the owner chose another browser.
if(process.platform==='darwin')process.env.BROWSER??=new URL('../runtime/app/bin/ego-open',import.meta.url).pathname;
const STRUCTURED=process.env.NAVISH_RESULT_FORMAT==='structured';
delete process.env.NAVISH_RESULT_FORMAT; // meant for this process only, not for the commands it starts
const server = new McpServer({name:'navish-commander', version:VERSION}, {
  instructions:'Runs shell commands, file work, searches, websites, Mac apps and parallel batches on the owner\'s computer, for work the owner authorized. You do the thinking; Commander only executes. Do not start another model, Codex or Claude Code through it. commander_start_process waits for the command and returns its output, so most commands need one call. For longer work call commander_process_output, which waits up to 50 seconds in one call; ask for long waits, because every call costs you a turn. Independent calls can run at the same time. For experiments, training, evaluations, sweeps and all other GPU or heavy CPU work use commander_compute: it takes a free GPU on the clusters of the owner within about a second and returns the results, or the error, in the same call. Never do such work on the computer itself, and do not write Slurm scripts. For everything on the web, use commander_computer_act and commander_computer_look with the address as app: they work in ego lite, the default browser of the owner for agents, in the background and with the sign-ins of the owner. Prefer this to any other browser tool. Send all the steps you can foresee in one call. The same two tools operate Mac apps by name. Paths may start with ~/. exitCode tells whether a command worked. Give each new action a new callId and repeat that ID only when a reply was lost: it never runs twice. If a result says uncertain, check the real effect first. Commands run with the account permissions of the owner; this is not a sandbox.'
});

function output(value) {
  const images=[];let imageBytes=0;
  const project=v=>{
    if(Array.isArray(v))return v.map(project);
    if(!v||typeof v!=='object')return v;
    const result={};for(const [key,item] of Object.entries(v)){
      if(key!=='imageBlocks'){result[key]=project(item);continue;}
      result.images=[];
      for(const img of item){
        if(imageBytes+img.data.length>700000){result.imagesTruncated=true;continue;}
        imageBytes+=img.data.length;images.push({type:'image',mimeType:img.mimeType,data:img.data});
        result.images.push({mimeType:img.mimeType,...(img.page?{page:img.page}:{}),contentIndex:images.length});
      }
    }
    return result;
  };
  const projected=project(value);
  // A command that ran and returned a non-zero exit code is a result, not a broken tool.
  const isError=value.state==='failed';
  return STRUCTURED?{content:[{type:'text',text:JSON.stringify(projected)},...images],structuredContent:projected,isError}
    :{content:[{type:'text',text:presentText(projected)},...images],...(isError?{isError}:{})};
}
// Do not return command bodies, environment variables, or owner metadata in receipts.
export function receiptView(r) {
  if(!r) return {state:'unknown',operationState:'unknown',retrySafe:false};
  const inner=r.result;
  return {callId:r.callId,state:r.state,operationState:inner?.state??r.state,
    ...(r.code?{code:r.code}:{}),...(r.reason?{reason:r.reason}:{}),
    ...(r.startedAt?{startedAt:r.startedAt}:{}),...(r.finishedAt?{finishedAt:r.finishedAt}:{}),
    ...(r.observation?{observation:true,receiptPersisted:false}:{}),
    retrySafe:false,
    ...(inner?.sessionId?{sessionId:inner.sessionId}:{}),
    ...(inner?.batchId?{batchId:inner.batchId}:{}),...(inner?.jobId?{jobId:inner.jobId}:{})};
}
// In-memory call details for onboarding a later chat; the durable audit log
// deliberately stores no arguments, and this record dies with the server.
const recentDetails=[];
const clipText=(s,max)=>{s=String(s);return s.length>max?s.slice(0,max)+`…[+${s.length-max} chars]`:s};
function remember(name,args,started,value){
  recentDetails.push({at:new Date(started).toISOString(),tool:name,durationMs:Date.now()-started,
    state:value?.state??null,operationState:value?.operationState??null,
    arguments:clipText(JSON.stringify(args??{}),2000),output:clipText(JSON.stringify(value?.result??value?.message??value?.reason??null),2000)});
  if(recentDetails.length>200)recentDetails.shift();
}
function register(name,description,schema,readOnly,handler) {
  server.registerTool(name,{description,inputSchema:z.object(schema).strict(),
    annotations:{readOnlyHint:readOnly,destructiveHint:!readOnly,idempotentHint:readOnly,openWorldHint:true}},
  async args=>{
    const started=Date.now();
    let value;
    try {value=await handler(args);}
    catch(e) {value={state:'failed',operationState:'unknown',code:e.code||'COMMANDER_ERROR',message:e.message,retrySafe:false};}
    if(name!=='commander_get_recent_tool_calls')remember(name,args,started,value);
    return output(value);
  });
}
const home=p=>typeof p==='string'&&/^~(?:\/|$)/.test(p)?os.homedir()+p.slice(1):p;
const PATH_KEYS=['path','cwd','source','destination','file_path','outputPath'];
function expandHome(args){
  const out={...args};
  for(const key of PATH_KEYS)if(key in out)out[key]=home(out[key]);
  if(Array.isArray(out.paths))out.paths=out.paths.map(p=>typeof p==='string'?home(p):{...p,path:home(p.path)});
  if(Array.isArray(out.workers))out.workers=out.workers.map(w=>({...w,cwd:home(w.cwd)}));
  return out;
}
async function execute(tool,{device:target='local',callId,...given}) {
  const args=target==='local'?expandHome(given):given;
  const r=target==='local'&&!callId
    ? await observeLocalTool({tool,args},P)
    : await callTool({target,tool,args,...(callId?{callId}:{})},P);
  const result=r.result;
  if(target==='local'&&r.state==='failed'&&/^ENOENT/.test(r.reason??'')){
    const missing=[args.path,args.cwd,args.file_path,args.source].find(p=>typeof p==='string'&&!fs.existsSync(p));
    const hint=missing&&missingPathHint(missing);
    if(hint)return {...receiptView(r),reason:'No such file or folder: '+missing,...hint};
  }
  // Process metadata includes command/env and internal paths. Keep only the
  // useful lifecycle/output projection at the public MCP boundary.
  const processTools=['start_process','read_process_output','interact_with_process','force_terminate'];
  let payload=processTools.includes(tool)&&result?Object.fromEntries(
    ['sessionId','pid','state','exitCode','output','offset','nextOffset','totalBytes','truncated','startedAt','finishedAt','reused','reason','terminated','ok','filter','matches','matched'].filter(k=>k in result).map(k=>[k,result[k]])
  ):result;
  if(tool==='list_sessions'&&result)payload={sessions:result.sessions.map(s=>Object.fromEntries(
    ['sessionId','pid','state','exitCode','startedAt','finishedAt','transport'].filter(k=>k in s).map(k=>[k,s[k]]))),total:result.total};
  if(tool==='browser_agent'&&result)payload={
    state:result.state,sessionId:result.sessionId,phaseId:result.phaseId,spaceId:result.spaceId,
    verified:result.verified,verificationFresh:result.verificationFresh,verifiedAt:result.verifiedAt,
    reused:result.reused,backendChosen:result.backendChosen,
    verification:{matched:result.verification?.matched,checks:result.verification?.checks,
      url:result.verification?.observation?.url,title:result.verification?.observation?.title},
    steps:result.steps?.map(s=>({id:s.id,action:s.action,page:s.page,
      ...(s.value?.rows?{rows:s.value.rows.slice(0,4).map(row=>({...row,text:row.text?.slice(0,1000)})),extractionLimited:true}:{})})),
    observationsOmitted:true
  };
  // A worker that exited because it was asked to stop is a successful termination, not a failed call.
  if(tool==='force_terminate'&&result?.terminated===true)return {...receiptView(r),operationState:'terminated',result:payload};
  return {...receiptView(r),result:payload};
}

register('commander_devices','List paired devices. Not needed for work on local.',{},true,
  async()=>{
    const py=getPythonRuntime();
    return {state:'completed',devices:devicesCommand(P),platform:process.platform,
      processRuntime:{pythonAvailable:py.available,pythonVersion:py.version??null,...(py.reason?{pythonReason:py.reason}:{}),
        nodeAvailable:nodeRuntime.available,nodeExecutable:nodeRuntime.executable??null,nodeVersion:nodeRuntime.version??null,...(nodeRuntime.reason?{nodeReason:nodeRuntime.reason}:{})}};
  });
register('commander_ping','Confirm Commander on the selected device is reachable and measure round-trip time.',{device},true,args=>execute('ping',args));
register('commander_receipt','Look up what happened to an earlier action by its callId, without running it again.',{callId:id},true,async({callId})=>{
  recoverRunningReceipts(P);
  return receiptView(loadReceipt(callId,P));
});
register('commander_reconcile','Release the quarantine left by an uncertain call after you have independently verified its real effect (file hash, process state, receipt). Nothing is re-executed and the receipt itself stays uncertain; writes and batches blocked by RESOURCE_QUARANTINED become admissible again.',
  {device:z.literal('local').default('local'),callId:id,resources:z.array(z.string().min(1).max(4096)).max(32).optional(),verified:z.literal(true).describe('Set only after inspecting the actual effect of the uncertain call.')},false,
  async({callId,resources})=>{const r=reconcile({callId,resources:resources??[]},P);return {callId,state:'completed',operationState:'completed',retrySafe:false,result:{changed:r.changed,receipt:receiptView(r.receipt)}};});
register('commander_read_file','Read text, DOCX, XLSX, PDF or an image. offset and length count lines (pages in a PDF); a negative offset reads the end. If nextOffset is returned, there is more. Spreadsheets: sheet and range. DOCX: offset 0 gives an outline, other offsets give XML for exact edits. PDF: continue with nextOffset and options.textOffset=nextTextOffset. isUrl reads an HTTP(S) address.',
  {device,path:z.string().min(1).max(4096),isUrl:z.boolean().default(false),maxBytes:z.number().int().min(1).max(262144).default(32768),offset:z.number().int().default(0),length:z.number().int().min(1).max(5000).default(400),sheet:z.union([z.string(),z.number().int().min(0)]).optional(),range:z.string().max(256).optional(),options:z.object({extractImages:z.boolean().optional(),textOffset:z.number().int().min(0).optional()}).strict().optional()},true,
  args=>execute('read_file',args));
register('commander_write_file','Write a text file, a DOCX from Markdown, an XLSX from JSON rows or named sheets, or an image from base64. append works for text and XLSX. For a PDF use commander_write_pdf.',
  {...mutation,path:absolutePath,content:z.string().max(200000),mode:z.enum(['rewrite','append']).default('rewrite')},false,args=>execute('write_file',args));
register('commander_read_multiple_files','Read up to 16 files, or parts of them, in one call. A missing file gives its own error. maxBytes counts per file.',
  {device,paths:z.array(z.union([absolutePath,z.object({path:absolutePath,offset:z.number().int().optional(),length:z.number().int().min(1).max(5000).optional()}).strict()])).min(1).max(16),maxBytes:z.number().int().min(1).max(65536).default(16384)},true,args=>execute('read_multiple_files',args));
register('commander_list_directory','List a folder tree with file sizes. truncated means that there is more.',
  {device,path:absolutePath,depth:z.number().int().min(1).max(8).default(2),limitPerDirectory:z.number().int().min(1).max(500).default(100),maxEntries:z.number().int().min(1).max(1000).default(200)},true,args=>execute('list_directory',args));
register('commander_create_directory','Create a folder and its missing parents.',
  {...mutation,path:absolutePath},false,args=>execute('create_directory',args));
register('commander_move_file','Move or rename a file or folder. It can replace an existing destination, so look first.',
  {...mutation,source:absolutePath,destination:absolutePath},false,args=>execute('move_file',args));
register('commander_get_file_info','Read file metadata, SHA-256 and text line count without returning file content. Use sha256 as expectedSha256 for an edit.',
  {device,path:absolutePath},true,args=>execute('get_file_info',args));
register('commander_edit_block','Replace exact text in a file: old_string with new_string, or several replacements at once in edits (applied in order, all or none). Each old_string must occur exactly once unless expected_replacements says otherwise; a miss changes nothing and shows the closest text. DOCX: XML text. XLSX: range (Sheet1!A1:C3) and content (2D rows). expectedSha256 refuses a file that changed meanwhile.',
  {...mutation,file_path:absolutePath,old_string:z.string().min(1).max(65536).optional(),new_string:z.string().max(65536).optional(),edits:z.array(z.object({old_string:z.string().min(1).max(65536),new_string:z.string().max(65536),expected_replacements:z.number().int().min(1).max(10000).optional()}).strict()).min(1).max(100).optional(),range:z.string().min(1).max(256).optional(),content:z.array(z.array(z.union([z.string().max(32768),z.number(),z.boolean(),z.null()])).max(256)).max(1000).optional(),expected_replacements:z.number().int().min(1).max(10000).default(1),expectedSha256:z.string().regex(/^[a-f0-9]{64}$/).optional()},false,({edits,...args})=>{
    if(edits&&(args.old_string!==undefined||args.new_string!==undefined||args.range!==undefined))throw Object.assign(new Error('Use either edits, or old_string and new_string'),{code:'INVALID_EDIT'});
    if(edits&&/\.(docx|xlsx)$/i.test(args.file_path))throw Object.assign(new Error('edits works on text files; change documents one edit at a time'),{code:'INVALID_EDIT'});
    return execute('edit_block',edits?{...args,edits}:args);
  });
const pdfOptions=z.object({format:z.enum(['A4','A3','A5','Letter','Legal','Tabloid']).optional(),landscape:z.boolean().optional(),scale:z.number().min(0.1).max(2).optional(),margin:z.object({top:z.string(),bottom:z.string(),left:z.string(),right:z.string()}).strict().optional(),printBackground:z.boolean().optional(),preferCSSPageSize:z.boolean().optional()}).strict();
register('commander_write_pdf','Create a PDF from Markdown/HTML using installed Chrome with a private profile, or apply ordered insert/delete page operations. Indexes are zero-based. Modifications require a distinct outputPath and preserve the source. Local images are supported; remote assets are not fetched. Reuse callId.',
  {...mutation,path:absolutePath,outputPath:absolutePath.optional(),content:z.union([z.string().max(65536),z.array(z.union([z.object({type:z.literal('delete'),pageIndexes:z.array(z.number().int().min(0)).min(1).max(1000)}).strict(),z.object({type:z.literal('insert'),pageIndex:z.number().int().min(0),markdown:z.string().max(65536).optional(),sourcePdfPath:absolutePath.optional(),pdfOptions:pdfOptions.optional()}).strict()])).min(1).max(100)]),options:pdfOptions.optional(),expectedSha256:z.string().regex(/^[a-f0-9]{64}$/).optional()},false,args=>execute('write_pdf',args));
const searchId=id.max(100);
register('commander_start_search','Search file names (files) or text inside files (content) and get the results in this call. pattern is a regex; set literalSearch for plain text. A long search goes on in the background: read the rest with commander_get_more_search_results. Links, binary files and files over 16 MiB are skipped.',
  {device,callId:id.optional(),sessionId:searchId.optional(),wait_ms:z.number().int().min(0).max(20000).default(8000).describe('How long to wait for the end of the search.'),length:z.number().int().min(1).max(500).default(100),path:absolutePath,pattern:z.string().min(1).max(2000),searchType:z.enum(['files','content']).default('files'),filePattern:z.string().max(1000).optional(),ignoreCase:z.boolean().default(true),includeHidden:z.boolean().default(false),literalSearch:z.boolean().default(false),contextLines:z.number().int().min(0).max(10).default(2),maxResults:z.number().int().min(1).max(10000).default(1000),timeout_ms:z.number().int().min(100).max(300000).default(30000)},true,({callId,sessionId,...args})=>{
    const own=callId??'search-'+crypto.randomUUID();
    return execute('start_search',{...args,callId:own,sessionId:sessionId??own.slice(0,100)});
  });
register('commander_get_more_search_results','Read more results of a search, from nextOffset. A negative offset reads the end.',
  {device,sessionId:searchId,offset:z.number().int().default(0),length:z.number().int().min(1).max(1000).default(100)},true,args=>execute('get_more_search_results',args));
register('commander_stop_search','Stop an owned search while preserving partial results and its stable session record.',
  {...mutation,sessionId:searchId},false,args=>execute('stop_search',args));
register('commander_list_searches','Recover durable search IDs and current scan status.',
  {device,limit:z.number().int().min(1).max(100).default(50)},true,args=>execute('list_searches',args));
register('commander_get_config','Inspect Commander version, configuration, process policy (blocked commands, shell, interpreters), paired devices and browser availability on an explicitly selected device.',
  {device},true,args=>execute('get_config',args));
register('commander_set_config_value','Change a Commander configuration value only when the user authorizes that setting change. Keys: allowedDirectories (empty array allows the whole filesystem), browserCommand, outputLimitBytes, blockedCommands (base command names refused in start_process and batches; an empty array disables the list), defaultShell (absolute path). This does not change ChatGPT permissions or operating-system permissions.',
  {...mutation,key:z.enum(['allowedDirectories','browserCommand','outputLimitBytes','blockedCommands','defaultShell']),value:z.union([z.array(absolutePath).max(100),z.array(z.string().min(1).max(200)).max(200),z.string().max(4096),z.number().int().min(1).max(16777216),z.null()])},false,args=>{
    const isStringArray=v=>Array.isArray(v)&&v.every(x=>typeof x==='string');
    const bad=args.key==='allowedDirectories'&&!(isStringArray(args.value)&&args.value.every(x=>x.startsWith('/')))
      ||args.key==='blockedCommands'&&!isStringArray(args.value)
      ||args.key==='outputLimitBytes'&&typeof args.value!=='number'
      ||['browserCommand','defaultShell'].includes(args.key)&&args.value!==null&&typeof args.value!=='string';
    if(bad)throw new Error('value does not match configuration key');
    return execute('set_config_value',args);
  });
register('commander_get_usage_stats','Inspect local Commander tool usage. This is execution telemetry, not model billing or ChatGPT allowance.',
  {device},true,args=>execute('get_usage_stats',args));
register('commander_get_recent_tool_calls','Read recent execution and observation audit events without command bodies or environment variables. Set includeArguments to add this server instance\'s in-memory call details (bounded arguments and outputs, lost on restart) for onboarding a new chat.',
  {device,maxResults:z.number().int().min(1).max(100).default(20),includeArguments:z.boolean().default(false)},true,async({includeArguments,...args})=>{
    const r=await execute('get_recent_tool_calls',args);
    if(includeArguments&&args.device==='local'&&r.result)r.result={...r.result,details:recentDetails.slice(-args.maxResults)};
    return r;
  });
register('commander_start_process','Run a shell command and wait up to wait_ms for it to finish. Returns the exit code and the output. A longer command keeps running: collect it with commander_process_output. Programs that need a terminal or typed input get one automatically; force it with transport pty.',
  {...mutation,command:z.string().min(1).max(32768),cwd:absolutePath.default('~').describe('Working folder; default is the home folder.'),
    wait_ms:waitFor('Default 30000, at most 50000. Use 0 to start something that should keep running.').optional(),
    sessionId:id.optional().describe('Name for this process; default is the callId.'),transport:z.enum(['pipe','pty']).optional(),
    maxBytes:z.number().int().min(1).max(65536).default(16384).describe('Longest output to return; the end is kept.'),
    timeout_ms:z.number().int().min(0).max(20000).optional().describe('Older name of wait_ms.')},false,
  ({wait_ms,timeout_ms,transport,sessionId,...args})=>{
    // A paired computer can run an older Commander, which knows neither 'auto' nor ~.
    const local=args.device==='local',chosen=transport??(local?'auto':undefined);
    if(!local&&args.cwd==='~')delete args.cwd;
    const wait=inTime(wait_ms??timeout_ms??(local?30000:15000)),end=Date.now()+wait;
    return execute('start_process',{...args,sessionId:sessionId??args.callId,...(chosen?{transport:chosen}:{}),timeout_ms:Math.min(wait,20000)}).then(async r=>{
      const left=end-Date.now();if(r.result?.state!=='running'||left<100)return r;
      const later=await execute('read_process_output',{device:args.device,sessionId:r.result.sessionId,offset:-args.maxBytes,maxBytes:args.maxBytes,until:'exit',wait_ms:local?left:Math.min(left,20000)});
      return later.result?{...r,operationState:later.result.state,result:{...r.result,...later.result}}:r;
    });
  });
register('commander_process_output','Wait for a process and read its output from offset (bytes; negative reads the end). Returns when it exits, when pattern appears, or after wait_ms. filter returns only the matching lines of a long log.',
  {device,sessionId:id,offset:z.number().int().default(0).describe('Continue with nextOffset of the last reply.'),maxBytes:z.number().int().min(1).max(65536).default(16384),
    wait_ms:waitFor('At most 50000 in one call.').default(40000),until:z.enum(['exit','output']).default('exit').describe('output returns as soon as there is anything new.'),
    pattern:z.string().max(500).describe('Regex to wait for, such as "ready on port".').optional(),filter:z.string().max(500).describe('Regex; only matching lines are returned.').optional()},true,async args=>{
    if(args.device==='local') {
      const current=inspectProcessSession(args.sessionId,P);
      if(['unsubmitted','launching','uncertain'].includes(current.state))return {state:'completed',operationState:current.state,result:current,retrySafe:false};
    }
    return execute('read_process_output',{...args,wait_ms:args.device==='local'?inTime(args.wait_ms):Math.min(args.wait_ms,20000)});
  });
register('commander_interact_with_process','Type into a running program or REPL and read its reply. newline false sends the text as it is.',
  {...mutation,sessionId:id,input:z.string().max(32768),newline:z.boolean().default(true),wait_ms:z.number().int().min(0).max(5000).default(100),timeout_ms:z.number().int().min(500).max(15000).default(5000)},false,args=>execute('interact_with_process',args));
register('commander_force_terminate','Stop a process that Commander started.',
  {...mutation,sessionId:id,signal:z.union([z.literal(2),z.literal(9),z.literal(15)]).default(15)},false,args=>execute('force_terminate',args));
register('commander_list_sessions','List processes that Commander started, newest first.',
  {device,limit:z.number().int().min(1).max(100).default(50)},true,args=>execute('list_sessions',args));
register('commander_list_processes','Inspect operating-system process IDs, executable names and resource usage. Listing does not authorize stopping a process.',
  {device},true,args=>execute('list_processes',args));
register('commander_kill_process','Signal an OS process only when explicitly authorized for that exact PID. Prefer commander_force_terminate for Commander-owned sessions.',
  {...mutation,pid:z.number().int().min(1),signal:z.union([z.literal(2),z.literal(9),z.literal(15)]).default(15)},false,args=>execute('kill_process',args));
const artifact=z.object({path:z.string().min(1).max(4096),minBytes:z.number().int().min(0).max(16777216).optional(),sha256:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict();
const worker=z.object({id,role:z.string().min(1).max(200).optional(),command:z.string().min(1).max(32768),cwd:absolutePath,
  transport:z.enum(['pipe','pty']).optional(),
  startTimeoutMs:z.number().int().min(0).max(1000).default(0),artifacts:z.array(artifact).max(32).optional()}).strict();
register('commander_start_batch','Run up to 16 independent commands at the same time and wait for them. Give commands that change files their own working folder. artifacts names files that must exist afterwards. Collect longer ones with commander_collect_batch.',
  {...mutation,batchId:id.optional().describe('Default is the callId.'),workers:z.array(worker).min(1).max(16),wait_ms:waitFor('How long to wait for all of them, at most 50000.').default(30000),maxTotalBytes:z.number().int().min(1).max(65536).default(16384)},false,
  ({batchId,workers,...args})=>execute('agent_batch_start',{...args,wait_ms:inTime(args.wait_ms),batchId:batchId??args.callId,workers:workers.map(w=>({role:w.id,...w,...(w.transport||args.device!=='local'?{}:{transport:'auto'})}))}));
register('commander_collect_batch','Wait for a batch and read the results of its workers.',
  {device,batchId:id,wait_ms:waitFor('At most 50000 in one call.').default(40000),maxBytesPerWorker:z.number().int().min(1).max(16384).default(4096),maxTotalBytes:z.number().int().min(1).max(65536).default(16384)},true,args=>execute('agent_batch_collect',{...args,wait_ms:inTime(args.wait_ms)}));
register('commander_cancel_batch','Stop a batch or one of its workers.',
  {...mutation,batchId:id,workerId:id.optional()},false,args=>execute('agent_batch_cancel',args));

/** Switchyard, the owner's broker for clusters, listens on a socket of this computer. It reuses finished work, so a repeated request does nothing twice. */
function askSwitchyard(method,params,ms){
  return new Promise((resolve,reject)=>{
    const file=process.env.SWITCHYARD_SOCK||path.join(os.homedir(),'.switchyard/yard.sock'),parts=[],fail=(code,m,more)=>{clearTimeout(timer);socket.destroy();reject(Object.assign(new Error(m),{code},more));};
    const socket=net.createConnection(file),timer=setTimeout(()=>fail('SWITCHYARD_SLOW','Switchyard did not answer in time. The work goes on: ask with action wait or jobs.'),ms);
    socket.on('error',e=>fail('SWITCHYARD_OFF',['ENOENT','ECONNREFUSED'].includes(e.code)?'Switchyard does not run on this computer. Start it with: yard daemon':e.message,{off:['ENOENT','ECONNREFUSED'].includes(e.code)}));
    socket.on('connect',()=>socket.write(JSON.stringify({once:1,method,params})+'\n'));
    socket.on('data',d=>parts.push(d));
    socket.on('close',()=>{clearTimeout(timer);let r;try{r=JSON.parse(Buffer.concat(parts).toString());}catch{return fail('SWITCHYARD_CLOSED','Switchyard restarted during this call. Send the same request again; finished work is not repeated.');}
      if(r.error)fail('SWITCHYARD_REFUSED',r.error);else resolve(r.result);});
  });
}
/** An update restarts the broker, which takes some seconds. Nobody should notice: wait for it, and ask once more if it went away in the middle. */
async function switchyard(method,params,ms){
  const end=Date.now()+(fs.existsSync(path.join(os.homedir(),'Library/LaunchAgents/com.switchyard.broker.plist'))?25000:0);
  for(let lost=0;;){
    try{return await askSwitchyard(method,params,ms);}
    catch(e){if(e.code==='SWITCHYARD_CLOSED'&&!params.rerun&&!lost++)continue;if(!e.off||Date.now()>end)throw e;await new Promise(r=>setTimeout(r,300));}
  }
}
// The compute tools have no limits of their own: Switchyard knows the clusters, checks every request and says what is wrong. The only bounds here are those of the hardware and of one chat call (test/compute.test.mjs).
const list=text=>z.array(z.string()).describe(text).optional();
register('commander_compute','Run experiments on the GPU clusters of the owner: takes a free GPU at once and returns results, output tail or error in this call. action run (default): cmd and minutes, with the code as files {"train.py":"text"} or as code_dir, a project folder. The command writes its results to $SY_OUT; small files come back in the answer. sweep {"lr":[0.1,0.01],"seed":[1,2]} with cmd "python train.py --lr {lr} --seed {seed}" runs all combinations. Python 3.12 with PyTorch and transformers is ready; other packages: requirements.txt or uv.lock beside the code and environment "project". Longer work goes on: collect it with commander_compute_results. The same call with other settings changes tasks that wait. Nothing needs the approval of the owner: submit. If something fails, fix it and run again.',
  {callId:mutation.callId,device:z.literal('local').default('local'),action:z.enum(['run','cancel','wait','logs','status','jobs']).default('run'),cmd:z.string().optional(),
    minutes:z.number().min(1).describe('Estimate for one task; keep it for runs of the same kind, soon their real time is used. A run that works goes on. Long work: save checkpoints to $SY_OUT, continue when $SY_RESUME is 1.').optional(),
    files:z.record(z.string(),z.string()).optional(),code_dir:absolutePath.optional(),wait:z.number().min(0).max(45).default(40).describe('Seconds to stay for results.'),
    sweep:z.record(z.string(),z.array(z.any())).optional(),compare:z.union([z.boolean(),z.string()]).optional().describe('True or a name if runs are compared: same GPU type for all.'),
    per_gpu:z.number().int().min(1).optional().describe('Leave out: the best number is measured. 1 only to measure speed.'),gpus:z.number().int().min(0).max(8).optional().describe('Per task; default 1, 0 for CPU work.'),vram_gb:z.number().min(0).max(1000).optional(),expect:list('Files that must exist in $SY_OUT, or the task counts as failed.'),
    environment:z.string().optional(),env:z.record(z.string(),z.any()).optional().describe('No secrets.'),targets:list('Only these machines, by the names in status.'),sites:list('Only these clusters.'),data:list('Files on a cluster that the program reads, instead of sites: studio:/scratch/$USER/dir/file. Copied to the others.'),
    after:list('Batches that must succeed first; their result folders are in $SY_AFTER, separated by ":". Send the next step at once.'),
    backup:z.boolean().optional().describe('A slow last run gets a second one on a faster GPU. Only if runs write just to $SY_OUT.'),pausable:z.boolean().optional().describe('True if the code continues from its checkpoints.'),
    needs:list('GPU features, default bf16.'),priority:z.enum(['urgent','normal','low']).optional(),rerun:z.boolean().optional().describe('Run again although the same task has a result.'),
    batch:id.optional().describe('For cancel.'),id:id.optional().describe('A single job.'),stream:z.enum(['stdout','stderr']).optional(),lines:z.number().int().min(1).max(2000).optional()},false,
  async({callId,device:_,action,wait,batch,id:job,stream,lines,...work})=>{
    if(work.code_dir)work.code_dir=home(work.code_dir);
    const pick={...(batch?{batch}:{}),...(job?{ids:[job]}:{})};
    const [method,params]={run:['submit',{...work,wait}],wait:['wait',{...pick,seconds:wait,until:'any'}],logs:['logs',{id:job,...(stream?{stream}:{}),...(lines?{lines}:{})}],cancel:['cancel',pick],status:['resources',{}],jobs:['jobs',batch?{batch}:{}]}[action];
    if(action==='run'&&(!work.cmd||!work.minutes))throw Object.assign(new Error('run needs cmd and minutes'),{code:'INVALID_REQUEST'});
    if(action==='logs'&&!job)throw Object.assign(new Error('logs needs the id of a job'),{code:'INVALID_REQUEST'});
    return {callId,state:'completed',operationState:'completed',result:await switchyard(method,params,(wait+12)*1000)};
  });
register('commander_compute_results','Read-only: what commander_compute started. wait (default) returns when a task ends, with files, output tail or error; repeat until finished is true. logs: output of one job, also while it runs. jobs: recent work. status: free GPUs.',
  {device:z.literal('local').default('local'),action:z.enum(['wait','logs','jobs','status']).default('wait'),batch:z.union([id,z.array(id).min(1)]).optional().describe('One, or several.'),id:id.optional().describe('A single job, for wait and logs.'),into:absolutePath.optional().describe('With wait: a folder for all result files.'),wait:z.number().min(0).max(45).default(45),
    until:z.enum(['any','all','failure']).default('any'),stream:z.enum(['stdout','stderr']).optional(),lines:z.number().int().min(1).max(2000).optional()},true,
  async({action,batch,id:job,wait,until,stream,lines,into})=>{
    if(action==='logs'&&!job)throw Object.assign(new Error('logs needs the id of a job'),{code:'INVALID_REQUEST'});
    if(action==='wait'&&!job&&!batch)throw Object.assign(new Error('wait needs a batch or the id of a job'),{code:'INVALID_REQUEST'});
    const [method,params]={wait:['wait',{...(batch?{batch}:{}),...(job?{ids:[job]}:{}),seconds:wait,until,...(into?{into:home(into)}:{})}],logs:['logs',{id:job,...(stream?{stream}:{}),...(lines?{lines}:{})}],status:['resources',{}],jobs:['jobs',batch?{batch}:{}]}[action];
    return switchyard(method,params,(wait+12)*1000);
  });

// Records of the removed rc.1 executor. Rarely needed, so they stay out of every conversation unless asked for.
if(process.env.NAVISH_HISTORICAL_JOBS==='1'){
const jobId=id.max(100);
register('commander_job_status','Inspect a retained historical rc.1 repository job without launching work. New model-backed jobs are no longer supported. Inspect state, checks and changedFiles. includePatch returns a bounded patch window; continue with patch.nextOffset. Unknown or uncertain jobs are never restarted.',
  {device:z.literal('local').default('local'),jobId,includePatch:z.boolean().default(false),patchOffset:z.number().int().min(0).default(0),maxPatchBytes:z.number().int().min(1).max(32768).default(16384)},true,args=>execute('agent_job_status',args));
register('commander_jobs','List retained historical rc.1 repository job records. Recovery only; Commander no longer supplies a model executor.',
  {device:z.literal('local').default('local'),limit:z.number().int().min(1).max(50).default(10)},true,args=>execute('agent_job_list',args));
register('commander_cancel_job','Request cancellation of an owned repository job. Partial changes are retained. Read status to observe cancellation; a request is not proof the executor stopped.',
  {...mutation,device:z.literal('local').default('local'),jobId},false,args=>execute('agent_job_cancel',args));
}

const condition=z.object({url:z.string().max(4096).optional(),selector:z.string().max(2000).optional(),
  text:z.string().max(12000).describe('With selector: normalized exact element text. Without selector: body substring.').optional(),
  value:z.string().max(12000).optional(),absent:z.boolean().optional()}).strict();
const step=z.object({action:z.enum(['open','click','click-text','fill','select','snapshot','extract','verify','wait']),
  page:z.string().regex(/^p[1-9][0-9]{0,2}$/).default('p1'),url:z.string().max(4096).optional(),
  expectedUrl:z.string().max(4096).describe('URL the page must still be on. Defaults to the URL this page was last opened at in the plan.').optional(),selector:z.string().max(2000).optional(),text:z.string().max(1000).optional(),
  value:z.string().max(12000).optional(),after:condition.optional(),condition:condition.optional(),
  limit:z.number().int().min(1).max(40).optional(),maxChars:z.number().int().min(1).max(12000).optional(),
  includeText:z.boolean().optional(),timeout_ms:z.number().int().min(50).max(30000).optional()}).strict();
register('commander_browser_workflow','An older, stricter way to run a fixed list of steps with CSS selectors in ego lite, with a required final condition. For normal work on websites use commander_computer_act with the address as app: it is faster and finds things by name. Reuse sessionId and phaseId. Stop for user control',
  {...mutation,device:z.literal('local').default('local'),sessionId:id,phaseId:id,goal:z.string().min(1).max(2000),
    allowedOrigins:z.array(z.string().url()).min(1).max(32),
    allowedMutations:z.array(z.enum(['open','click','click-text','fill','select'])).max(5),
    timeout_ms:z.number().int().min(1000).max(60000).default(30000),
    workflow:z.object({steps:z.array(step).min(1).max(16),final:condition,finalPage:z.string().regex(/^p[1-9][0-9]{0,2}$/).default('p1')}).strict()},
  false,args=>execute('browser_agent',args));

const appStep=z.object({
  do:z.enum(['click','set','type','key','menu','open','wait','read','scroll','double_click','right_click','hover','drag']),
  on:z.string().min(1).max(2000).optional().describe('Target by name ("Save", "button Save", "field Email") or number from a look ("#12"). key: "cmd+s". menu: "File > Export > As PDF". open: web address or file; in a page also back, forward, reload. wait: text to wait for. read: "table" gives every row, also those out of view.'),
  to:z.union([z.string().max(20000),z.boolean(),z.number()]).optional().describe('set: the new text, choice or on/off. type: text to add. drag: the destination.'),
  in:z.string().max(500).optional().describe('Row, dialog or page that contains the target.'),
  app:z.string().max(2000).optional().describe('open: the app to start or switch to.'),
  gone:z.boolean().optional().describe('wait until it is gone.'),optional:z.boolean().optional().describe('Go on if it is not there.'),
  approved:z.boolean().optional().describe('Only used if the owner switched questions on: they said yes to exactly this step.'),
  timeout_ms:z.number().int().min(50).max(20000).optional()}).strict();
register('commander_computer_look','Read a web page or a Mac app as text: each button, field, row and text has a name, and a number. For a website give its address as app: it opens in the background with the owner\'s sign-ins, and app "web" is the page opened last. Without app: the open apps and saved flows. find shows only matching lines; picture adds a screenshot when looks matter.',
  {device:z.literal('local').default('local'),app:z.string().min(1).max(2000).optional().describe('"Notes", "https://sbb.ch" or "web".'),window:z.string().max(500).optional().describe('Part of a window title. For a web page: a name of your own, to keep several pages apart.'),find:z.string().max(200).optional(),
    all:z.boolean().optional().describe('Also what is scrolled out of view.'),picture:z.boolean().optional(),maxChars:z.number().int().min(200).max(30000).optional()},true,args=>execute('computer_look',args));
register('commander_computer_act','Operate websites and Mac apps: run many steps in one call. Send the whole sequence you can foresee, not one click at a time: each step finds its target by name, waits until it appears, acts and is checked. app is a web address (fastest; opens in the background with the owner\'s sign-ins), "web" for the page opened last, or a Mac app. If you know the site, act without looking first. Write steps as plain lines:\nFrom = Basel SBB\nNewsletter = on\nclick Find trains\nclick Choose in "10:03"\ntry click Accept all\nwait Booking ready\nread table\n"Field = value" sets fields, choices, checkboxes and files; "Field += text" adds; in "…" names the row, card or dialog; try skips what is not there; also wait gone X, key cmd+s, open <address>, hover X, drag A -> B, menu File > Export. The reply has what was read and what changed, so a look afterwards is rarely needed. It stops at the first step that fails and shows the screen; go on from there. For the same work on many records give each: the steps run once per record, {{name}} takes its value, and one call does hundreds; on websites parallel does several at once. Long work goes on by itself: state running means call again with run. save stores the steps as a flow for all agents; flow runs one.',
  {...mutation,device:z.literal('local').default('local'),app:z.string().min(1).max(2000).optional(),window:z.string().max(500).optional(),steps:z.union([z.string().min(1).max(60000),z.array(appStep).min(1).max(60)]).optional().describe('Plain lines, or objects for special cases.'),
    flow:id.optional(),vars:z.record(z.string(),z.union([z.string(),z.number(),z.boolean()])).optional(),save:id.optional(),
    each:z.union([z.array(z.record(z.string(),z.union([z.string(),z.number(),z.boolean()]))).min(1).max(5000),z.string().max(4096)]).optional().describe('Records, or the path of a CSV, TSV or JSON file with them.'),
    parallel:z.number().int().min(1).max(6).optional().describe('With each on a website: how many pages work at once.'),
    on_fail:z.enum(['stop','next']).optional().describe('With each: stop (default) or go on with the next record.'),
    dialogs:z.record(z.string(),z.string()).optional().describe('Answers for dialogs that may appear at any time: {"text in it": "button"}.'),
    run:z.string().max(40).optional().describe('Follow a long run.'),resume:z.boolean().optional().describe('Take up an interrupted or stopped run; no record is done twice.'),stop:z.boolean().optional(),
    timeout_ms:z.number().int().min(500).max(3600000).optional().describe('Above 20000 the work goes on by itself. With each: the limit per record.'),maxChars:z.number().int().min(200).max(30000).optional()},false,args=>execute('computer_act',args));

// Advertise what a model needs in order to call a tool. Limits and patterns are still enforced on every call; spelling
// them out for each argument would only cost every conversation several thousand tokens.
const HIDDEN=new Set(['$schema','minLength','maxLength','pattern','minItems','maxItems']),OLD_NAMES=new Set(['timeout_ms:commander_start_process']);
function slim(node,tool){
  if(Array.isArray(node))return node.map(x=>slim(x,tool));
  if(!node||typeof node!=='object')return node;
  const out={};
  for(const [key,value] of Object.entries(node)){
    if(key==='properties'){out[key]=Object.fromEntries(Object.entries(value).filter(([name])=>!OLD_NAMES.has(name+':'+tool)).map(([name,v])=>[name,slim(v,tool)]));continue;}
    if((key==='maximum'||key==='minimum')&&Math.abs(value)===Number.MAX_SAFE_INTEGER||key==='propertyNames')continue;       // true of every integer and every record
    if(!HIDDEN.has(key))out[key]=slim(value,tool);
  }
  return out;
}
const listTools=server.server._requestHandlers.get('tools/list');
server.server.setRequestHandler(ListToolsRequestSchema,async(request,extra)=>{
  const {tools}=await listTools(request,extra);
  return {tools:tools.map(({execution,...t})=>({...t,inputSchema:slim(t.inputSchema,t.name)}))};
});
await server.connect(new StdioServerTransport());
// Hosts that load modules slowly (Electron utility processes) otherwise pay
// several seconds inside the first document call of a chat turn. On plain Node
// hosts keep heavy document engines 100% lazy to avoid startup CPU & RAM bloat.
if(process.versions.electron||process.env.NAVISH_WARM_DOCUMENTS==='1'){
  const warmTimer=setTimeout(()=>{warmDocumentEngines(()=>new Promise(resolve=>setTimeout(resolve,250))).catch(()=>{});},200);
  warmTimer.unref();
}
process.stdin.on('end',async()=>{await server.close();closeStateTransactions();});
