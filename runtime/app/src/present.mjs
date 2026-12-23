/** What a model reads. Durable records keep the full structured result; this file only decides how to show it. */
const ESC=String.fromCharCode(27),BEL=String.fromCharCode(7);
const ANSI=new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|${ESC}[PX^_][^${ESC}]*${ESC}\\\\|${ESC}\\[[0-?]*[ -/]*[@-~]|${ESC}[()][A-Za-z0-9]|${ESC}[=>78cDEHMNOZ]`,'g');

/** Terminal output as plain text: no colour codes, no CRLF, only the final state of a progress line. */
export function cleanOutput(text){
  let s=String(text??'');
  if(s.includes(ESC))s=s.replace(ANSI,'');
  if(s.includes('\b'))for(let previous;previous!==s;){previous=s;s=s.replace(/[^\n\b]\x08/g,'');}
  if(!s.includes('\r'))return s;
  return s.replace(/\r+\n/g,'\n').split('\n').map(line=>{
    if(!line.includes('\r'))return line;
    const parts=line.split('\r');
    for(let i=parts.length-1;i>=0;i--)if(parts[i].trim())return parts[i].trimEnd();
    return '';
  }).join('\n');
}

const NOISE=new Set(['retrySafe','observation','receiptPersisted','startedAt','finishedAt','connectorOperation','callId','auditRecorded']);
const drop=(o,keys)=>Object.fromEntries(Object.entries(o).filter(([k,v])=>!keys.has(k)&&v!==undefined&&v!==null));
const head=o=>JSON.stringify(drop(o,new Set()));
const seconds=(a,b)=>{const ms=Date.parse(b)-Date.parse(a);return Number.isFinite(ms)&&ms>=0?Math.round(ms/100)/10:undefined;};
const join=(header,body)=>body===''||body==null?header:header+'\n'+body;

function processText(v,r){
  const running=r.state==='running'||r.state==='launching';
  return join(head({state:r.state,exitCode:r.exitCode,sessionId:r.sessionId??v.sessionId,seconds:seconds(r.startedAt,r.finishedAt),
    ...(running?{note:'still running; collect it with commander_process_output',nextOffset:r.nextOffset}:{}),
    ...(r.truncated&&!r.filter&&!(running&&r.nextOffset===r.totalBytes&&!r.offset)?{shownBytes:[r.offset,r.nextOffset],totalBytes:r.totalBytes}:{}),
    ...(r.filter?{filter:r.filter,matches:r.matches,nextOffset:r.nextOffset,totalBytes:r.totalBytes}:{}),
    ...(r.matched!==undefined?{matched:r.matched}:{}),reused:r.reused||undefined,reason:r.reason}),cleanOutput(r.output));
}
function fileText(r){
  if(typeof r.content!=='string')return null;
  const {content,...rest}=r;
  const whole=!rest.offset&&!rest.hasMore&&!rest.truncated;
  const meta=rest.type==='text'?{path:rest.path,size:rest.size,...(whole?{}:{offset:rest.offset,lines:rest.returnedLines,nextOffset:rest.nextOffset}),
    ...(rest.partialLastLine?{partialLastLine:true}:{}),...(rest.truncated?{truncated:true}:{})}:rest;
  return join(head(meta),content);
}
function treeText(r){
  const lines=r.entries.map(e=>e.type==='directory'?e.path+'/':e.type==='truncated'?`${e.path}/… ${e.hidden} more`:`${e.path}${e.type==='symlink'?' ->':''}  ${e.size}`);
  return join(head({root:r.root,entries:r.entries.length,truncated:r.truncated||undefined}),lines.join('\n'));
}
function searchText(r){
  const {results,...rest}=r,out=[];
  const files=new Map();
  for(const x of results){
    if(x.line===undefined){out.push(x.path??JSON.stringify(x));continue;}
    // Neighbouring matches share context. Each line appears once; a match wins over its appearance as context.
    let lines=files.get(x.path);if(!lines)files.set(x.path,lines=new Map());
    (x.before??[]).forEach((t,i,all)=>{const n=x.line-all.length+i;if(!lines.has(n))lines.set(n,'- '+t);});
    lines.set(x.line,': '+x.text+(x.lineTruncated?' …':''));
    (x.after??[]).forEach((t,i)=>{const n=x.line+1+i;if(!lines.has(n))lines.set(n,'- '+t);});
  }
  for(const [file,lines] of files){
    out.push(file);let last=null;
    for(const [n,text] of [...lines].sort((p,q)=>p[0]-q[0])){if(last!==null&&n>last+1)out.push('  …');out.push(`  ${n}${text}`);last=n;}
  }
  const running=['running','launching'].includes(rest.state);
  return join(head({state:rest.state,sessionId:rest.sessionId,total:rest.totalResults,...(rest.hasMore?{nextOffset:rest.nextOffset}:{}),
    ...(rest.truncated?{truncated:true}:{}),...(rest.skippedFiles?{skippedFiles:rest.skippedFiles}:{}),...(running?{note:'still searching'}:{}),reason:rest.reason}),out.join('\n'));
}
function batchText(r){
  const parts=r.workers.map(w=>join('# '+head({id:w.id,state:w.state,exitCode:w.exitCode,sessionId:w.sessionId,
    ...(w.outputTruncated?{outputBytes:w.outputBytes,note:'tail only'}:{}),...(w.artifacts?.length?{artifacts:w.artifacts}:{}),launchError:w.launchError,reason:w.reason}),cleanOutput(w.output)));
  const counts=Object.fromEntries(Object.entries(r.counts??{}).filter(([,n])=>n));
  return join(head({state:r.state,batchId:r.batchId,counts,...(r.waitExpired?{note:'still running; collect again'}:{})}),parts.join('\n'));
}

/** Text for one tool result. Anything without a special form stays compact JSON, so nothing is hidden silently. */
export function presentText(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return JSON.stringify(value??null);
  const r=value.result;
  if(value.state!=='completed'||!r||typeof r!=='object'){
    const failed=drop(value,new Set([...NOISE].filter(k=>k!=='callId')));
    if(value.state==='failed'){delete failed.callId;delete failed.operationState;}
    if(failed.result===null)delete failed.result;
    if(['uncertain','queued','running'].includes(value.state)&&value.connectorOperation?.operationId)failed.operationId=value.connectorOperation.operationId;
    return JSON.stringify(failed);
  }
  if(r.computer===true&&typeof r.text==='string')return join(head(r.head??{}),r.text);
  if(typeof r.output==='string'&&(r.sessionId||r.pid)&&!Array.isArray(r.workers))return processText(value,r);
  if(Array.isArray(r.workers))return batchText(r);
  if(Array.isArray(r.entries)&&typeof r.root==='string')return treeText(r);
  if(Array.isArray(r.results)&&typeof r.totalResults==='number')return searchText(r);
  if(Array.isArray(r.files)&&r.files.every(f=>f&&typeof f.path==='string'))
    return r.files.map(f=>f.error?head({path:f.path,error:f.error}):fileText(f)??JSON.stringify(f)).join('\n\n');
  const file=typeof r.path==='string'?fileText(r):null;
  if(file!==null)return file;
  const {operationState,...rest}=drop(value,NOISE);
  delete rest.result;delete rest.sessionId;delete rest.batchId;delete rest.jobId;delete rest.state;
  const flat=drop(r,new Set());
  return JSON.stringify({state:operationState&&operationState!=='completed'?operationState:undefined,...rest,...flat});
}
/** The response a client receives: one readable text block plus images. The structured copy is not sent twice. */
export function presentResponse(response){
  let value=response?.structuredContent;
  if(!value||typeof value!=='object')return response;
  return {content:[{type:'text',text:presentText(value)},...(response.content??[]).filter(c=>c.type!=='text')],
    // A command that ran and returned a non-zero exit code is a result, not a broken tool.
    ...(['failed','uncertain','blocked','expired'].includes(value.state)?{isError:true}:{})};
}
