import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import {promisify} from 'node:util';
import {canonical,toolResult} from './queue.mjs';
import {sha} from './auth.mjs';
import catalog from './catalog.json' with {type:'json'};

const gzip=promisify(zlib.gzip);
const gunzip=promisify(zlib.gunzip);
const JOURNAL_FILE_RE=/^([a-f0-9]{64})\.json(\.gz)?$/;
const READ_ONLY_TOOLS=new Set(catalog.tools.filter(t=>t.annotations?.readOnlyHint===true).map(t=>t.name));
export const DEFAULT_READ_COMPRESS_THRESHOLD_BYTES=4096;

async function atomicWriteBufferAsync(file,data,{sync=false}={}){
  const tmp=`${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  const fh=await fsp.open(tmp,'w',0o600);
  try{
    await fh.writeFile(data);
    if(sync)await fh.sync();
  }finally{
    await fh.close();
  }
  await fsp.rename(tmp,file);
}

async function loadRecord(stateDir,id){
  const jsonFile=path.join(stateDir,id+'.json');
  try{
    return JSON.parse(await fsp.readFile(jsonFile,'utf8'));
  }catch(err){
    if(err?.code!=='ENOENT')throw err;
  }
  const gzFile=jsonFile+'.gz';
  try{
    const raw=await fsp.readFile(gzFile);
    return JSON.parse((await gunzip(raw)).toString('utf8'));
  }catch(err){
    if(err?.code==='ENOENT')return null;
    throw err;
  }
}

async function saveFinishedRecord(stateDir,id,record,{mutating,compressThresholdBytes=DEFAULT_READ_COMPRESS_THRESHOLD_BYTES}={}){
  const jsonFile=path.join(stateDir,id+'.json');
  const serialized=JSON.stringify(record);
  const state=record.response?.structuredContent?.state;
  const opState=record.response?.structuredContent?.operationState;
  const uncertain=state==='uncertain'||opState==='uncertain';
  // Mutating receipts and uncertain records are ALWAYS persisted verbatim as
  // uncompressed .json with fsync durability before upload acknowledgement.
  if(mutating||uncertain){
    await atomicWriteBufferAsync(jsonFile,Buffer.from(serialized,'utf8'),{sync:true});
    return;
  }
  // Completed read-only results do not require write-ahead fsync; compress
  // large payloads transparently into .json.gz to prevent multi-GB growth.
  const byteLen=Buffer.byteLength(serialized,'utf8');
  if(byteLen>=compressThresholdBytes){
    const compressed=await gzip(Buffer.from(serialized,'utf8'),{level:1});
    if(compressed.byteLength<byteLen){
      await atomicWriteBufferAsync(jsonFile+'.gz',compressed,{sync:false});
      // Remove any legacy uncompressed copy if present.
      await fsp.unlink(jsonFile).catch(err=>{if(err?.code!=='ENOENT')throw err;});
      return;
    }
  }
  await atomicWriteBufferAsync(jsonFile,Buffer.from(serialized,'utf8'),{sync:false});
}

/** What this computer knows about a call: its reply, that it runs, or nothing. */
export async function recorded(stateDir,id){
  const r=/^[a-f0-9]{64}$/.test(id)?await loadRecord(stateDir,id):null;
  return r?.response?{fingerprint:r.fingerprint,response:r.response}:{state:r?'running':'unknown'};
}

function correlate(job,response){
  let value=response?.structuredContent;
  if(!value){try{value=JSON.parse(response.content.find(c=>c.type==='text').text);}catch{}}
  // A request that the server refused as malformed never ran. Say what was wrong, so the caller can correct it.
  const refused=response?.isError===true&&response.content?.find(c=>c.type==='text')?.text;
  if((!value||typeof value!=='object')&&typeof refused==='string'&&/-32602|validation error|invalid arguments/i.test(refused))
    value={state:'failed',code:'INVALID_ARGUMENTS',message:refused.slice(0,2000),dispatched:false};
  if(!value||typeof value!=='object'||Array.isArray(value))
    return toolResult({state:'uncertain',code:'MCP_RESULT_NOT_STRUCTURED',operationId:job.id,retrySafe:false},true);
  // Persist the request identity with the result before upload. A client can
  // detect a misplaced output and recover this exact operation without replay.
  // Never echo command bodies, file contents, environment or owner metadata.
  const connectorOperation={operationId:job.id,toolName:job.name,requestSha256:job.fingerprint};
  for(const key of ['device','path','callId','sessionId','batchId','jobId','repository'])
    if(typeof job.args[key]==='string')connectorOperation[key]=job.args[key];
  const correlated={...value,connectorOperation};
  return {...response,...toolResult(correlated,response.isError===true),
    content:[{type:'text',text:JSON.stringify(correlated)},...(response.content??[]).filter(c=>c.type!=='text')]};
}

export async function executeJournaledJob({job,stateDir,call,upload,now=()=>Date.now(),compressThresholdBytes=DEFAULT_READ_COMPRESS_THRESHOLD_BYTES}){
  if(!/^[a-f0-9]{64}$/.test(job.id??'')||sha(canonical({name:job.name,args:job.args}))!==job.fingerprint||
    !Number.isSafeInteger(job.expiresAt)||typeof job.mutating!=='boolean'||
    (job.mutating&&(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(job.args?.callId??'')||job.id!==sha('mutation:'+job.args.callId))))throw Error('INVALID_JOB');
  const file=path.join(stateDir,job.id+'.json');
  const receivedAt=now();let record=await loadRecord(stateDir,job.id);
  // The relay normally notices this. Without an answer it would send the job again and again.
  if(record&&record.fingerprint!==job.fingerprint){
    const response=toolResult({state:'failed',code:'CALL_ID_CONFLICT',dispatched:false,retrySafe:false,operationId:job.id,callId:job.args.callId??null},true);
    await upload({id:job.id,fingerprint:job.fingerprint,response});return response;
  }
  if(!record?.response){
    let response;
    if(record?.state==='running'&&job.mutating){
      const r=await call('commander_receipt',{callId:job.args.callId});
      const v=r.structuredContent??JSON.parse(r.content[0].text);
      response=toolResult({...v,recoveredAfterAgentRestart:true,operationId:job.id,
        message:'Recovered the original receipt without replay. Observe the original worker/batch or verify the artifact before further mutation.'},v.state!=='completed');
    }else if(now()>job.expiresAt){
      response=toolResult({state:'expired',code:'NOT_DISPATCHED',dispatched:false,operationId:job.id,retrySafe:false},true);
    }else{
      // Write-ahead fsync is mandatory before dispatching any mutating job.
      // Async fs.promises runs fsync on the libuv threadpool so concurrent
      // read-only calls are never blocked on the JS event loop, while strictly
      // completing fsync + atomic rename before call() is invoked.
      if(job.mutating){
        const running=Buffer.from(JSON.stringify({id:job.id,fingerprint:job.fingerprint,mutating:true,state:'running',startedAt:now()}),'utf8');
        await atomicWriteBufferAsync(file,running,{sync:true});
      }
      try{response=await call(job.name,job.args);}
      catch{response=toolResult({state:'uncertain',operationId:job.id,callId:job.args.callId??null,code:'MCP_RESPONSE_NOT_OBSERVED',retrySafe:false},true);}
    }
    response=correlate(job,response);
    record={id:job.id,fingerprint:job.fingerprint,mutating:job.mutating,state:'finished',createdAt:job.createdAt,receivedAt,finishedAt:now(),response};
    // The reply does not wait for the disk. If this computer stops in between, the record still says "running", and the receipt of the
    // runtime tells how it ended.
    const [saved,sent]=await Promise.allSettled([saveFinishedRecord(stateDir,job.id,record,{mutating:job.mutating,compressThresholdBytes}),upload({id:job.id,fingerprint:job.fingerprint,response:record.response})]);
    for(const r of [saved,sent])if(r.status==='rejected')throw r.reason;
    return record.response;
  }
  await upload({id:job.id,fingerprint:job.fingerprint,response:record.response});
  return record.response;
}

function isProvablyCompletedReadOnly(record){
  if(!record||typeof record!=='object'||record.state!=='finished'||!record.response)return false;
  const sc=record.response?.structuredContent;
  if(!sc||typeof sc!=='object')return false;
  if(sc.state==='uncertain'||sc.operationState==='uncertain')return false;
  if(record.mutating===true)return false;
  if(record.mutating===false)return true;
  // Legacy records without an explicit `mutating` flag: only treat as read-only
  // when there is no mutation callId AND the tool is provably read-only in catalog.
  const op=sc.connectorOperation;
  if(!op||typeof op!=='object'||op.callId)return false;
  return typeof op.toolName==='string'&&READ_ONLY_TOOLS.has(op.toolName);
}

/**
 * Safely compact completed read-only journal entries in stateDir.
 * NEVER deletes or modifies active ('running'), queued, mutating, uncertain,
 * non-journal, or unparseable files.
 */
export async function compactJournal({
  stateDir,
  maxAgeMs=7*24*60*60*1000,
  maxReadBytes=64*1024*1024,
  maxReadFiles=2000,
  compressThresholdBytes=DEFAULT_READ_COMPRESS_THRESHOLD_BYTES,
  dryRun=false,
  now=()=>Date.now(),
}){
  const entries=await fsp.readdir(stateDir,{withFileTypes:true});
  const currentNow=now();
  let scanned=0,preserved=0,compressed=0,removed=0,bytesBefore=0,bytesAfter=0;
  const retainedReads=[];

  for(const ent of entries){
    if(!ent.isFile())continue;
    const match=JOURNAL_FILE_RE.exec(ent.name);
    if(!match)continue;
    scanned++;
    const filePath=path.join(stateDir,ent.name);
    const isGz=Boolean(match[2]);
    let stat;
    try{stat=await fsp.stat(filePath);}catch{continue;}
    bytesBefore+=stat.size;

    let record;
    try{
      const raw=await fsp.readFile(filePath);
      const text=isGz?(await gunzip(raw)).toString('utf8'):raw.toString('utf8');
      record=JSON.parse(text);
    }catch{
      // Never delete or alter unreadable/corrupted records.
      preserved++;
      bytesAfter+=stat.size;
      continue;
    }

    if(!isProvablyCompletedReadOnly(record)){
      preserved++;
      bytesAfter+=stat.size;
      continue;
    }

    const finishedAt=Number.isFinite(record.finishedAt)?record.finishedAt:stat.mtimeMs;
    const ageMs=currentNow-finishedAt;
    if(ageMs>maxAgeMs){
      if(!dryRun)await fsp.unlink(filePath).catch(err=>{if(err?.code!=='ENOENT')throw err;});
      removed++;
      continue;
    }

    let finalPath=filePath,finalSize=stat.size;
    if(!isGz&&stat.size>=compressThresholdBytes){
      const rawBuf=await fsp.readFile(filePath);
      const gzBuf=await gzip(rawBuf,{level:1});
      if(gzBuf.byteLength<stat.size){
        if(!dryRun){
          const gzPath=filePath+'.gz';
          await atomicWriteBufferAsync(gzPath,gzBuf,{sync:false});
          await fsp.unlink(filePath).catch(err=>{if(err?.code!=='ENOENT')throw err;});
          finalPath=gzPath;
        }
        finalSize=gzBuf.byteLength;
        compressed++;
      }
    }
    retainedReads.push({filePath:finalPath,size:finalSize,finishedAt});
  }

  // Enforce bounded read-only retention (oldest completed reads evicted first).
  retainedReads.sort((a,b)=>a.finishedAt-b.finishedAt);
  let readBytes=retainedReads.reduce((sum,r)=>sum+r.size,0);
  let readCount=retainedReads.length;
  for(const item of retainedReads){
    if(readBytes<=maxReadBytes&&readCount<=maxReadFiles){
      bytesAfter+=item.size;
      continue;
    }
    if(!dryRun)await fsp.unlink(item.filePath).catch(err=>{if(err?.code!=='ENOENT')throw err;});
    readBytes-=item.size;
    readCount--;
    removed++;
  }

  return {scanned,preserved,compressed,removed,bytesBefore,bytesAfter,bytesSaved:Math.max(0,bytesBefore-bytesAfter),dryRun};
}
