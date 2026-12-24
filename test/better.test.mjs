/** What an agent sees and how much waiting it has to do itself. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {cleanOutput,presentText,presentResponse} from '../runtime/app/src/present.mjs';
import {needsTerminal,readOutputWindow} from '../runtime/app/src/process.mjs';
import {recoverRunningReceipts} from '../runtime/app/src/receipts.mjs';
import {paths} from '../runtime/app/src/config.mjs';

async function lab(extra={}){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'nc-better-')));
  const {NAVISH_RESULT_FORMAT:_,NAVISH_HISTORICAL_JOBS:__,...env}=process.env;
  const client=new Client({name:'better',version:'1'});
  await client.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve('src/server.mjs')],stderr:'ignore',
    env:{...env,HOME:root,NAVISH_CONFIG_DIR:root+'/.c',NAVISH_STATE_DIR:root+'/.s',NAVISH_DATA_DIR:root+'/.d',...extra}}));
  let n=0;
  const raw=(name,args={},read=false)=>client.callTool({name:'commander_'+name,arguments:read?args:{callId:'call-'+(++n),...args}});
  const text=async(...a)=>(await raw(...a)).content[0].text;
  return {root,client,raw,text,read:(name,args)=>text(name,args,true),close:async()=>{await client.close();fs.rmSync(root,{recursive:true,force:true});}};
}
const header=t=>JSON.parse(t.split('\n',1)[0]),body=t=>t.slice(t.indexOf('\n')+1);

test('one call runs a command: only callId and command are needed, and the reply is plain text',async()=>{
  const l=await lab();
  try{
    const r=await l.raw('start_process',{command:"printf 'a\\033[31mred\\033[0m\\r\\n10%%\\r100%%\\n'; pwd"});
    assert.equal(r.structuredContent,undefined);assert.equal(r.isError,undefined);
    const h=header(r.content[0].text);
    assert.equal(h.state,'completed');assert.equal(h.exitCode,0);assert.equal(body(r.content[0].text),'ared\n100%\n'+l.root+'\n');
    assert.ok(Object.keys(h).length<=4,'no bookkeeping in the reply: '+Object.keys(h));
  }finally{await l.close();}
});
test('the data form is a choice of one client and does not leak into the commands it starts',async()=>{
  const l=await lab({NAVISH_RESULT_FORMAT:'structured'});
  try{
    const r=await l.raw('start_process',{command:'echo "[$NAVISH_RESULT_FORMAT]"'});
    assert.equal(r.structuredContent.result.output,'[]\n');
  }finally{await l.close();}
});
test('a non-zero exit code is a result, not a tool error; a refused call is an error with a reason',async()=>{
  const l=await lab();
  try{
    const r=await l.raw('start_process',{command:'echo oops >&2; exit 3'});
    assert.equal(r.isError,undefined);assert.equal(header(r.content[0].text).exitCode,3);assert.match(r.content[0].text,/oops/);
    const b=await l.raw('start_process',{command:'sudo true'});
    assert.equal(b.isError,true);assert.match(b.content[0].text,/COMMAND_BLOCKED/);
  }finally{await l.close();}
});
test('waiting happens inside the call: exit, pattern, new output, and full pages',async()=>{
  const l=await lab();
  try{
    const a=header(await l.text('start_process',{command:'echo one; sleep 1.2; echo two; sleep 0.6; exit 4',wait_ms:0,sessionId:'w'}));
    assert.equal(a.state,'running');
    let t=Date.now(),r=await l.read('process_output',{sessionId:'w',pattern:'tw.'});
    assert.equal(header(r).matched,true);assert.equal(header(r).state,'running');assert.ok(Date.now()-t<1900);
    r=await l.read('process_output',{sessionId:'w'});assert.equal(header(r).exitCode,4);assert.equal(body(r),'one\ntwo\n');
    await l.text('start_process',{command:'yes 0123456789 | head -c 200000; sleep 30',wait_ms:300,sessionId:'big'});
    t=Date.now();r=await l.read('process_output',{sessionId:'big',maxBytes:1000});assert.ok(Date.now()-t<3000,'a full page returns at once');
    await l.text('force_terminate',{sessionId:'big'});
  }finally{await l.close();}
});
test('a pattern that would take for ever ends after a second and nobody else has to wait',async()=>{
  const l=await lab();try{
    await l.read('start_process',{callId:'evil',sessionId:'evil',command:`node -e "console.log('a'.repeat(60)+'!')"`,wait_ms:5000});const t=Date.now();
    for(const how of ['pattern','filter']){const r=await l.raw('process_output',{sessionId:'evil',offset:0,[how]:'(a+)+$'},true).then(x=>JSON.stringify(x),e=>String(e));assert.match(r,/takes too long/);}assert.ok(Date.now()-t<6000);
    assert.match(await l.read('process_output',{sessionId:'evil',offset:0,filter:'(?i)A{3}'}),/aaa/);
    assert.match(JSON.stringify(await l.raw('process_output',{sessionId:'evil',offset:0,filter:'('},true).catch(e=>String(e))),/invalid filter/);
  }finally{await l.close?.();await l.end?.();}
});
test('filter reads only the matching lines of a long log',async()=>{
  const l=await lab();
  try{
    await l.text('start_process',{command:'for i in $(seq 1 5000); do echo "step $i loss 0.$i"; done; echo "ERROR boom"',sessionId:'log'});
    const r=await l.read('process_output',{sessionId:'log',filter:'ERROR|step 4999'});
    assert.equal(body(r),'step 4999 loss 0.4999\nERROR boom');assert.equal(header(r).matches,2);
  }finally{await l.close();}
});
test('commands never hang on stdin or a pager, and REPLs still get a terminal',async()=>{
  const l=await lab();
  try{
    const r=await l.text('start_process',{command:'cat; read x; echo "rest:$x"; echo $PAGER $GIT_PAGER',wait_ms:8000});
    assert.equal(header(r).state,'completed');assert.equal(body(r),'rest:\ncat cat\n');
    await l.text('start_process',{command:'sleep 20',wait_ms:0,sessionId:'closed'});
    const no=await l.raw('interact_with_process',{sessionId:'closed',input:'x'});
    assert.equal(no.isError,true);assert.match(no.content[0].text,/transport \\"pty\\"/);
    await l.text('force_terminate',{sessionId:'closed'});
    await l.text('start_process',{command:'python3 -i',wait_ms:500,sessionId:'repl'});
    const out=await l.text('interact_with_process',{sessionId:'repl',input:'print(6*7)',wait_ms:800});
    assert.match(out,/42/);await l.text('force_terminate',{sessionId:'repl'});
  }finally{await l.close();}
  for(const c of ['python3','python3 -i','bash','ssh host','vim a.txt','docker exec -it x bash','sqlite3 a.db','FOO=1 node'])assert.equal(needsTerminal(c),true,c);
  for(const c of ['python3 a.py','python3 -c "x"','bash run.sh','ssh host ls','ssh -N host','git log','node a.js','ls','python3 a.py; bash','sqlite3 a.db "select 1"','psql -c "select 1"'])assert.equal(needsTerminal(c),false,c);
});
test('a repeated callId returns the first result and does not run again',async()=>{
  const l=await lab();
  try{
    const args={callId:'same',command:'echo x >> n; cat n',cwd:'~'};
    const a=await l.text('start_process',args),b=await l.text('start_process',args);
    assert.equal(a,b);assert.equal(fs.readFileSync(l.root+'/n','utf8'),'x\n');
  }finally{await l.close();}
});
test('several edits in one call: in order, all or none',async()=>{
  const l=await lab();
  try{
    const f=l.root+'/a.py';fs.writeFileSync(f,'a = 1\nb = 2\nc = 3\n');
    const ok=await l.text('edit_block',{file_path:'~/a.py',edits:[{old_string:'a = 1',new_string:'a = 10'},{old_string:'a = 10\nb = 2',new_string:'a = 10\nb = 20'}]});
    assert.equal(JSON.parse(ok).replacements,2);assert.equal(fs.readFileSync(f,'utf8'),'a = 10\nb = 20\nc = 3\n');
    const bad=await l.raw('edit_block',{file_path:f,edits:[{old_string:'c = 3',new_string:'c = 30'},{old_string:'missing',new_string:'x'}]});
    assert.equal(bad.isError,true);assert.match(bad.content[0].text,/edit 2 of 2/);assert.equal(fs.readFileSync(f,'utf8'),'a = 10\nb = 20\nc = 3\n');
  }finally{await l.close();}
});
test('files: ~ paths, parts of several files, and a hint for a wrong path',async()=>{
  const l=await lab();
  try{
    fs.mkdirSync(l.root+'/My Project');fs.writeFileSync(l.root+'/My Project/notes.md',Array.from({length:50},(_,i)=>'line '+i).join('\n'));
    const r=await l.read('read_multiple_files',{paths:['~/My Project/notes.md',{path:'~/My Project/notes.md',offset:10,length:2}]});
    assert.match(r,/line 0\nline 1/);assert.match(r,/"nextOffset":12\}\nline 10\nline 11$/);
    const miss=await l.raw('read_file',{path:'~/my-project/notes.md'},true),m=JSON.parse(miss.content[0].text);
    assert.equal(miss.isError,true);assert.deepEqual(m.similar,['My Project']);assert.equal(m.existingFolder,l.root);
    assert.match(await l.read('list_directory',{path:'~/My Project'}),/\nnotes\.md {2}\d+$/);
  }finally{await l.close();}
});
test('a search returns its results in the same call',async()=>{
  const l=await lab();
  try{
    fs.writeFileSync(l.root+'/x.txt','one\nTwo\nthree\nfour\nfive\nsix\nseven two\n');
    const r=await l.read('start_search',{path:'~',pattern:'(?i)two',searchType:'content',contextLines:1});
    assert.equal(header(r).state,'completed');assert.equal(header(r).total,2);
    assert.match(r,/x\.txt\n {2}1- one\n {2}2: Two\n {2}3- three\n {2}…\n {2}6- six\n {2}7: seven two$/);
  }finally{await l.close();}
});
test('a search below a hidden folder finds the same as a search elsewhere, with and without the fast scanner',async()=>{
  const l=await lab();
  try{
    const seen=[];
    for(const top of ['plain','.hidden/deep']){
      const root=path.join(l.root,top,'p');
      for(const [name,text] of [['a.js','needle 1'],['src/b.js','x\nneedle 2'],['src/lib/c.mjs','needle 3'],['src/lib/d.txt','needle 4'],['.secret/e.js','needle 5'],['.f.js','needle 6'],['src/.git/g.js','needle 7'],['node_modules/h.js','needle 8'],['src/we ird [1].js','needle 9']]){
        fs.mkdirSync(path.dirname(path.join(root,name)),{recursive:true});fs.writeFileSync(path.join(root,name),text+'\n');
      }
      for(const [searchType,pattern] of [['content','needle'],['files','[a-z]']])for(const filePattern of [undefined,'*.js','*.js|*.txt','src/**/*.mjs','src/*.js','**/lib/?.txt'])for(const includeHidden of [false,true]){
        const found=[];
        // An empty lookahead changes nothing except that the slower JavaScript scanner does the work.
        for(const suffix of ['','(?=)']){
          const r=await l.raw('start_search',{path:root,pattern:pattern+suffix,searchType,includeHidden,contextLines:0,length:500,...(filePattern?{filePattern}:{})},true);
          const text=r.content[0].text;assert.equal(header(text).state,'completed');
          found.push(body(text).split('\n').filter(x=>x.startsWith(root)).map(x=>x.slice(root.length+1)).sort());
        }
        assert.deepEqual(found[0],found[1],JSON.stringify({top,searchType,filePattern,includeHidden}));
        assert.ok(found[0].length>=(filePattern?.includes('/')?1:3));seen.push(found[0].join());
      }
      const one=await l.read('start_search',{path:path.join(root,'src/b.js'),pattern:'needle',searchType:'content'});assert.equal(header(one).total,1);assert.match(one,/src\/b\.js\n/);
      const deep=await l.read('start_search',{path:root,pattern:'needle',searchType:'content',filePattern:'src/**/*.mjs'});assert.equal(header(deep).total,1);
    }
    assert.deepEqual(seen.slice(0,seen.length/2),seen.slice(seen.length/2));
  }finally{await l.close();}
});
test('a batch waits for all workers and shows each result',async()=>{
  const l=await lab();
  try{
    const r=await l.text('start_batch',{workers:[1,2,3].map(i=>({id:'w'+i,cwd:'~',command:`sleep 0.${i}; echo out${i}; exit ${i===3?5:0}`}))});
    assert.equal(header(r).state,'failed');assert.match(r,/"exitCode":5[^\n]*\nout3/);assert.match(r,/out1/);
  }finally{await l.close();}
});
test('the tool list is small and the old executor tools are gone',async()=>{
  const l=await lab();
  try{
    const {tools}=await l.client.listTools(),size=JSON.stringify(tools).length;
    assert.ok(!tools.some(t=>/_jobs?(_|$)/.test(t.name)));assert.ok(size<37000,'tool list has '+size+' characters');
  }finally{await l.close();}
});
test('text helpers keep content intact',()=>{
  assert.equal(cleanOutput('plain {"a":1}\n\ttab'),'plain {"a":1}\n\ttab');
  assert.equal(cleanOutput('x\r'),'x');assert.equal(cleanOutput('\u001b]0;title\u0007hi'),'hi');
  const f=path.join(os.tmpdir(),'nc-utf8-'+process.pid);fs.writeFileSync(f,'aé€😀'.repeat(50));
  let out='',at=0;for(;;){const p=readOutputWindow(f,at,7);if(!p.output)break;assert.ok(!p.output.includes('\ufffd'));out+=p.output;at=p.nextOffset;}
  assert.equal(out,'aé€😀'.repeat(50));assert.ok(!readOutputWindow(f,-6,100).output.includes('\ufffd'));fs.rmSync(f);
  const image={type:'image',mimeType:'image/png',data:'AA'};
  const p=presentResponse({content:[{type:'text',text:'{}'},image],structuredContent:{state:'completed',operationState:'completed',result:{path:'/a.png',type:'image'}}});
  assert.deepEqual(p.content[1],image);assert.equal(p.structuredContent,undefined);
  assert.match(presentText({state:'uncertain',operationState:'unknown',callId:'c',connectorOperation:{operationId:'f'.repeat(64)}}),/"callId":"c".*"operationId"/);
  assert.match(presentText({state:'completed',operationState:'completed',result:{strange:[1,{a:2}]}}),/"strange":\[1,\{"a":2\}\]/);
});
test('old receipts are scanned once per state folder, and a real running record is still recovered',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nc-scan-'));
  const P=paths({HOME:root});fs.mkdirSync(P.receiptsDir,{recursive:true});
  for(let i=0;i<1100;i++)fs.writeFileSync(path.join(P.receiptsDir,`r${i}.json`),JSON.stringify({callId:'r'+i,state:'completed'}));
  fs.writeFileSync(path.join(P.receiptsDir,'old.json'),JSON.stringify({callId:'old',state:'running',mutating:true,resources:[],owner:{pid:999999}}));
  assert.deepEqual(recoverRunningReceipts(P),['old']);
  assert.ok(fs.existsSync(path.join(P.stateRoot,'legacy-receipts-scanned.json')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(P.receiptsDir,'old.json'))).state,'uncertain');
  fs.rmSync(root,{recursive:true,force:true});
});

test('one call can wait for a long command, and shows how it ended',{timeout:110000},async()=>{
  const l=await lab();
  try{
    const command='yes 0123456789 | head -c 50000; sleep 21; echo the end; exit 5',[a,b]=await Promise.all([l.text('start_process',{command,wait_ms:40000,maxBytes:300}),l.text('start_batch',{workers:[{id:'x',cwd:l.root,command:'sleep 21; echo batch end'}],wait_ms:40000})]);
    const h=header(a);assert.equal(h.exitCode,5);assert.ok(h.seconds>=21&&h.seconds<26,String(h.seconds));assert.ok(a.endsWith('the end\n'));assert.ok(a.length<700,'only the end: '+a.length);
    assert.match(b,/batch end/);assert.equal(header(b).state,'completed');
    // Every reply comes before the way cuts it after 60 seconds, whatever wait was asked for.
    await l.text('start_process',{command:'sleep 70',wait_ms:0,sessionId:'long'});const from=Date.now(),long=header(await l.read('process_output',{sessionId:'long',wait_ms:200000}));
    assert.equal(long.state,'running');assert.match(long.note,/still running/);assert.ok(Date.now()-from>=49000&&Date.now()-from<53000,String(Date.now()-from));
    await l.text('start_process',{command:'yes 0123456789 | head -c 50000; sleep 1.5; echo last',wait_ms:0,sessionId:'tail'});
    assert.ok((await l.read('process_output',{sessionId:'tail',offset:-200,maxBytes:200})).endsWith('last\n'),'the end is read after the end');
  }finally{await l.close();}
});
