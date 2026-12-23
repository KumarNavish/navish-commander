import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads';
import {readJson,writeJson} from './util.mjs';

function findRg(){
  const candidates=[
    process.env.NAVISH_RG,
    ...(process.env.PATH||'').split(path.delimiter).filter(Boolean).map(d=>path.join(d,'rg')),
    path.join(os.homedir(),'.local','bin','rg'),
    '/opt/homebrew/bin/rg',
    '/usr/local/bin/rg',
    '/usr/bin/rg',
  ].filter(Boolean);
  for(const c of new Set(candidates)){
    try{fs.accessSync(c,fs.constants.X_OK);return c;}catch{}
  }
  return null;
}

function rgSafePattern(q){
  if(q.literalSearch)return true;
  const p=String(q.pattern||'');
  // Preserve JS RegExp semantics for lookarounds, backreferences, and nested quantifiers.
  if(/\(\?[=!<]|\\[1-9]|\([^)]*[+*?][^)]*\)[+*?{]/.test(p))return false;
  return true;
}

function stripEol(s){
  if(s.endsWith('\r\n'))return s.slice(0,-2);
  if(s.endsWith('\n'))return s.slice(0,-1);
  return s;
}

function decodeRgText(obj){
  if(!obj)return '';
  if(typeof obj.text==='string')return stripEol(obj.text);
  if(typeof obj.bytes==='string')return stripEol(Buffer.from(obj.bytes,'base64').toString('utf8'));
  return '';
}

function hasHiddenSegment(root,filePath){
  const rel=path.relative(root,filePath);
  if(!rel)return false;
  return rel.split(path.sep).some(seg=>seg.startsWith('.')&&seg!=='.'&&seg!=='..');
}

function runWithRg(rgBin,dir,q){
  return new Promise(resolve=>{
    const resultsPath=path.join(dir,'results.jsonl');
    const fd=fs.openSync(resultsPath,'wx',0o600);
    let count=0,bytes=0,scannedFiles=0,skippedFiles=0,truncated=false,settled=false,timedOut=false;
    const emit=row=>{
      const text=JSON.stringify(row)+'\n',size=Buffer.byteLength(text);
      if(count>=q.maxResults||bytes+size>16*1024*1024){truncated=true;return false;}
      fs.writeSync(fd,text);bytes+=size;count++;return true;
    };
    const globArgs=[];
    if(q.filePattern){
      const flag=q.ignoreCase?'--iglob':'--glob';
      for(const pat of q.filePattern.split('|').filter(Boolean))globArgs.push(flag,pat);
    }
    if(!q.includeHidden){
      globArgs.push('--glob','!.*','--glob','!**/.*/**');
    }
    // rg applies globs to paths below its working folder. Start it in the search folder, or a hidden folder above it
    // (~/.local, ~/.gemini) would count as hidden content and every search there would find nothing.
    const isDirectory=fs.statSync(q.path).isDirectory(),base=isDirectory?q.path:path.dirname(q.path),target=isDirectory?'.':'./'+path.basename(q.path);
    const baseArgs=['--no-config','--no-ignore','--sort','path'];
    if(q.includeHidden)baseArgs.push('--hidden');
    let args;
    if(q.searchType==='files'){
      args=['--files',...baseArgs,...globArgs,'--',target];
    }else{
      args=['--json',...baseArgs,'--max-filesize','16M',...globArgs];
      if(q.literalSearch)args.push('-F');
      if(q.ignoreCase)args.push('-i');
      if(q.contextLines>0)args.push('-C',String(q.contextLines));
      args.push('--',q.pattern,target);
    }
    const child=spawn(rgBin,args,{cwd:base,stdio:['ignore','pipe','pipe']});
    const done=(summary,fallback=false)=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      try{fs.fsyncSync(fd);}catch{}
      try{fs.closeSync(fd);}catch{}
      if(fallback){try{fs.unlinkSync(resultsPath);}catch{}}
      resolve({fallback,summary});
    };
    const timer=setTimeout(()=>{
      timedOut=true;
      try{child.kill('SIGKILL');}catch{}
      done({state:'timed_out',truncated:true,totalResults:count,scannedFiles,skippedFiles});
    },q.timeout_ms);

    const regex=q.literalSearch?null:new RegExp(q.pattern,q.ignoreCase?'i':'');
    const needleLower=q.ignoreCase?q.pattern.toLowerCase():q.pattern;
    const matchText=text=>regex?regex.test(text):(q.ignoreCase?text.toLowerCase().includes(needleLower):text.includes(q.pattern));

    let buf='',currentFile=null,fileLines=new Map(),fileMatches=[];
    const flushFile=()=>{
      if(!currentFile||!fileMatches.length){fileLines.clear();fileMatches=[];return true;}
      const ctx=q.contextLines||0;
      for(const ln of fileMatches){
        const raw=fileLines.get(ln)??'';
        const line=raw.slice(0,2000);
        const before=[],after=[];
        for(let k=Math.max(1,ln-ctx);k<ln;k++){const v=fileLines.get(k);if(v!==undefined)before.push(v.slice(0,2000));}
        for(let k=ln+1;k<=ln+ctx;k++){const v=fileLines.get(k);if(v!==undefined)after.push(v.slice(0,2000));}
        if(!emit({path:currentFile,line:ln,text:line,before,after,lineTruncated:raw.length>line.length})){
          try{child.kill('SIGKILL');}catch{}
          return false;
        }
      }
      fileLines.clear();fileMatches=[];
      return true;
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      if(settled||truncated)return;
      buf+=chunk;
      let nl;
      while((nl=buf.indexOf('\n'))!==-1){
        const line=buf.slice(0,nl);
        buf=buf.slice(nl+1);
        if(!line)continue;
        if(q.searchType==='files'){
          const filePath=path.resolve(base,line);
          if(!q.includeHidden&&hasHiddenSegment(q.path,filePath))continue;
          scannedFiles++;
          if(matchText(path.relative(q.path,filePath)||path.basename(filePath))){
            if(!emit({path:filePath})){try{child.kill('SIGKILL');}catch{}return;}
          }
          continue;
        }
        let msg;
        try{msg=JSON.parse(line);}catch{continue;}
        if(msg.type==='begin'){
          const p=decodeRgText(msg.data?.path);
          const abs=path.resolve(base,p);
          if(!q.includeHidden&&hasHiddenSegment(q.path,abs)){currentFile=null;fileLines.clear();fileMatches=[];continue;}
          currentFile=abs;
          fileLines.clear();fileMatches=[];
          scannedFiles++;
        }else if(msg.type==='context'){
          if(!currentFile)continue;
          const ln=msg.data?.line_number;
          if(ln!=null)fileLines.set(ln,decodeRgText(msg.data?.lines));
        }else if(msg.type==='match'){
          if(!currentFile)continue;
          const ln=msg.data?.line_number;
          if(ln!=null){
            fileLines.set(ln,decodeRgText(msg.data?.lines));
            fileMatches.push(ln);
          }
        }else if(msg.type==='end'){
          if(currentFile&&!flushFile())return;
          currentFile=null;
        }else if(msg.type==='summary'){
          const searches=msg.data?.stats?.searches;
          if(typeof searches==='number'&&searches>scannedFiles)scannedFiles=searches;
        }
      }
    });
    child.stderr.resume();
    child.on('error',()=>done(null,true));
    child.on('close',code=>{
      if(settled||timedOut)return;
      if(q.searchType==='content'&&currentFile)flushFile();
      // Exit code 0 = matches found, 1 = no matches, 2 = regex/flag error (fallback if no results emitted)
      if(code===2&&count===0&&!truncated){done(null,true);return;}
      done({state:'completed',totalResults:count,scannedFiles,skippedFiles,truncated});
    });
  });
}

function runWithWorker(dir,request,finish){
  const worker=new Worker(new URL(import.meta.url),{workerData:{dir,request}});
  // A regex, filesystem call, or huge line cannot prevent the supervisor from
  // enforcing the time budget. Partial results remain readable after timeout.
  const timer=setTimeout(async()=>{await worker.terminate();finish({state:'timed_out',truncated:true});},request.timeout_ms);
  worker.on('message',s=>{clearTimeout(timer);finish(s);});
  worker.on('error',e=>{clearTimeout(timer);finish({state:'failed',reason:e.message});});
  worker.on('exit',code=>{clearTimeout(timer);if(code===0)finish({state:'failed',reason:'search exited without a summary'});});
}

if(isMainThread){
  const dir=process.argv[2],request=readJson(path.join(dir,'request.json'));
  let settled=false;
  const finish=summary=>{if(settled)return;settled=true;writeJson(path.join(dir,'summary.json'),{...summary,finishedAt:new Date().toISOString()},0o600);};
  const rgBin=rgSafePattern(request)?findRg():null;
  if(rgBin){
    const res=await runWithRg(rgBin,dir,request);
    if(res.fallback)runWithWorker(dir,request,finish);
    else finish(res.summary);
  }else{
    runWithWorker(dir,request,finish);
  }
}else{
  const {dir,request:q}=workerData;
  const fd=fs.openSync(path.join(dir,'results.jsonl'),'wx',0o600);
  let count=0,bytes=0,scannedFiles=0,skippedFiles=0,truncated=false;
  const regex=q.literalSearch?null:new RegExp(q.pattern,q.ignoreCase?'i':'');
  const needleLower=q.ignoreCase?q.pattern.toLowerCase():q.pattern;
  const match=text=>regex?regex.test(text):(q.ignoreCase?text.toLowerCase().includes(needleLower):text.includes(q.pattern));
  // The same meaning as in ripgrep: without a slash a pattern is about the name, with one about the path below the search folder; ** goes through folders, * does not.
  function glob(pattern){
    const deep=pattern.includes('/'),re=new RegExp('^'+pattern.replace(/^\//,'').replace(/\*\*\/|\*\*|[\s\S]/g,t=>t==='**/'?'(?:.*/)?':t==='**'?'.*':t==='*'?'[^/]*':t==='?'?'[^/]':t.replace(/[\\^$+?.()|{}[\]]/g,'\\$&'))+'$',q.ignoreCase?'i':'');
    return file=>re.test(deep?path.relative(q.path,file).split(path.sep).join('/'):path.basename(file));
  }
  const filters=q.filePattern?q.filePattern.split('|').filter(Boolean).map(glob):null;
  const emit=row=>{
    const text=JSON.stringify(row)+'\n',size=Buffer.byteLength(text);
    if(count>=q.maxResults||bytes+size>16*1024*1024){truncated=true;return false;}
    fs.writeSync(fd,text);bytes+=size;count++;return true;
  };
  async function scanFileContent(file,size){
    // Single-read fast path for files up to 4 MiB avoids double-open + readline stream overhead.
    if(size<=4*1024*1024){
      let buf;
      try{buf=await fs.promises.readFile(file);}catch{skippedFiles++;return;}
      if(buf.subarray(0,Math.min(buf.length,8192)).includes(0)){skippedFiles++;return;}
      const text=buf.toString('utf8');
      const rawLines=text.split(/\r?\n/);
      if(rawLines.length&&rawLines[rawLines.length-1]===''&&text.endsWith('\n'))rawLines.pop();
      const ctx=q.contextLines||0;
      for(let i=0;i<rawLines.length;i++){
        if(truncated)break;
        const raw=rawLines[i];
        if(match(raw)){
          const line=raw.slice(0,2000);
          const before=[],after=[];
          for(let k=Math.max(0,i-ctx);k<i;k++)before.push(rawLines[k].slice(0,2000));
          for(let k=i+1;k<=Math.min(rawLines.length-1,i+ctx);k++)after.push(rawLines[k].slice(0,2000));
          if(!emit({path:file,line:i+1,text:line,before,after,lineTruncated:raw.length>line.length}))break;
        }
      }
      return;
    }
    let probe;
    try{const handle=await fs.promises.open(file,'r');try{probe=Buffer.alloc(Math.min(size,8192));await handle.read(probe,0,probe.length,0);}finally{await handle.close();}}
    catch{skippedFiles++;return;}
    if(probe.includes(0)){skippedFiles++;return;}
    const stream=fs.createReadStream(file,{encoding:'utf8'}),lines=readline.createInterface({input:stream,crlfDelay:Infinity});
    let lineNumber=0,before=[],pending=[];
    try{for await(const raw of lines){
      lineNumber++;const line=raw.slice(0,2000);
      for(const row of pending)row.after.push(line);
      while(pending.length&&pending[0].after.length>=q.contextLines){if(!emit(pending.shift()))break;}
      if(truncated)break;
      if(match(raw)){
        const row={path:file,line:lineNumber,text:line,before:[...before],after:[],lineTruncated:raw.length>line.length};
        if(q.contextLines)pending.push(row);else emit(row);
      }
      before.push(line);if(before.length>q.contextLines)before.shift();
      if(truncated)break;
    }
    for(const row of pending){if(!emit(row))break;}}
    catch{skippedFiles++;}
    finally{lines.close();stream.destroy();}
  }
  async function scan(file){
    if(truncated)return;
    let st;try{st=await fs.promises.lstat(file);}catch{skippedFiles++;return;}
    // Do not follow directory or file symlinks outside the selected tree.
    if(st.isSymbolicLink())return;
    if(st.isDirectory()){
      let entries;try{entries=await fs.promises.readdir(file,{withFileTypes:true});}catch{skippedFiles++;return;}
      for(const ent of entries.sort((a,b)=>a.name.localeCompare(b.name))){
        if(!q.includeHidden&&ent.name.startsWith('.'))continue;
        await scan(path.join(file,ent.name));if(truncated)break;
      }return;
    }
    if(!st.isFile()||(filters&&!filters.some(fits=>fits(file))))return;
    scannedFiles++;
    if(q.searchType==='files'){if(match(path.relative(q.path,file)||path.basename(file)))emit({path:file});return;}
    if(st.size>16*1024*1024){skippedFiles++;return;}
    await scanFileContent(file,st.size);
  }
  try{await scan(q.path);fs.fsyncSync(fd);parentPort.postMessage({state:'completed',totalResults:count,scannedFiles,skippedFiles,truncated});}
  finally{fs.closeSync(fd);}
}
