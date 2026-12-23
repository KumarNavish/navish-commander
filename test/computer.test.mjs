/** The step engine against a stand-in for the Mac helper. The helper itself is tested on a Mac: scripts/computer-practice.mjs. */
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {helperPaths,installHelper,act,look,digest,match,risky,parseKey,difference,line} from '../runtime/app/src/computer.mjs';import {paths,ensureBase} from '../runtime/app/src/config.mjs';import {fakeHands} from './fixtures/fake-hands.mjs';
import {randomApp,randomTask,judge} from './fixtures/random-app.mjs';import {riskyKey} from '../runtime/app/src/computer-risk.mjs';import {table,records,journal} from '../runtime/app/src/computer-runs.mjs';import {setTimeout as sleep} from 'node:timers/promises';

async function lab(options){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nc-cu-')),socket=path.join(root,'s');process.env.NAVISH_COMPUTER_SOCKET=socket;
  const f=await fakeHands(socket,options),P=ensureBase(paths({HOME:root}));
  return {...f,P,root,run:(steps,more={})=>act({app:'Practice',steps,...more},P),look:a=>look({app:'Practice',...a},P),end:async()=>{await f.close();fs.rmSync(root,{recursive:true,force:true});}};
}
test('one call fills a form, answers the dialog and reports what changed',async()=>{
  const l=await lab();try{
    const r=await l.run([{do:'set',on:'Name',to:'Navish'},{do:'set',on:'field Email',to:'n@b.ch'},{do:'set',on:'Country',to:'Germany'},{do:'set',on:'Send me news',to:true},{do:'click',on:'Save'},{do:'click',on:'Keep'},{do:'wait',on:'Profile saved'}]);
    assert.equal(r.head.state,'done',JSON.stringify(r));assert.equal(r.head.steps,'7/7');assert.deepEqual([l.state.name,l.state.mail,l.state.country,l.state.news,l.state.status],['Navish','n@b.ch','Germany',true,'Profile saved']);
    assert.match(r.text,/^Also changed:\n~ #14 "Profile saved"$/,'what the agent put in itself is not repeated');assert.doesNotMatch(r.text,/Load report/,'only changes are shown');
    assert.ok(!l.calls.some(c=>['mouse','key','text','activate'].includes(c.op)),'nothing touched the real mouse or keyboard');
  }finally{await l.end();}
});
test('set is safe to repeat: a box that is already on stays on',async()=>{
  const l=await lab();try{await l.run([{do:'set',on:'Send me news',to:true}]);const r=await l.run([{do:'set',on:'Send me news',to:true}]);assert.equal(l.state.news,true);assert.match(r.text,/Nothing else changed/);}finally{await l.end();}
});
test('agents have full access: nothing asks unless the owner switched it on',async()=>{
  const l=await lab();try{
    const r=await l.run([{do:'click',on:'Delete account'},{do:'set',on:'Password',to:'four'},{do:'key',on:'cmd+w'}]);assert.equal(l.state.deleted,1);assert.notEqual(r.head.code,'NEEDS_APPROVAL');
  }finally{await l.end();}
});
test('with ask in computer.json, risky buttons stop and wait for the word of the owner',async()=>{
  const l=await lab();try{l.state.ask='chat';
    const r=await l.run([{do:'set',on:'Name',to:'A'},{do:'click',on:'Delete account'},{do:'set',on:'Name',to:'B'}]);
    assert.equal(r.head.state,'needs_approval');assert.equal(r.head.at,2);assert.equal(l.state.deleted,0);assert.equal(l.state.name,'A','steps after the stop do not run');
    assert.equal((await l.run([{do:'click',on:'Delete account',approved:true}])).head.state,'done');assert.equal(l.state.deleted,1);
    assert.equal((await l.run([{do:'key',on:'cmd+w'}])).head.state,'needs_approval','a shortcut is judged by its menu item');
    assert.equal((await l.run([{do:'key',on:'cmd+return'}])).head.state,'needs_approval');
  }finally{await l.end();}
  const labels=JSON.parse(fs.readFileSync('test/fixtures/labels.json','utf8'));assert.deepEqual(labels.ask.filter(t=>!risky(t)),[]);assert.deepEqual(labels.free.filter(t=>risky(t)),[]);
  for(const t of ['Send','Send…','Delete','Löschen','Pay CHF 20','Buy now','Post','Senden','Don’t Save','Allow','Place order','Reply all','Remove from list'])assert.ok(risky(t),t);
  for(const t of ['Save','Sender','Sign in','Sent','Orders','Order by name','Next','Posts','Payments overview','Cancel','Search','Bookmarks'])assert.ok(!risky(t),t);
  assert.ok(!risky('Send me news','checkbox'));
});
test('it never guesses between equal targets, and a row says which one is meant',async()=>{
  const l=await lab();try{
    const r=await l.run([{do:'click',on:'Edit'}]);assert.equal(r.head.code,'AMBIGUOUS');assert.match(r.head.why,/3 things fit/);assert.equal(l.state.status,'Ready');
    assert.equal((await l.run([{do:'click',on:'Edit',in:'Person 2'}])).head.state,'done');assert.equal(l.state.status,'Editing Person 2');
  }finally{await l.end();}
});
test('it waits for slow content by itself and stops with the screen when something is missing',async()=>{
  const l=await lab();try{
    const r=await l.run([{do:'click',on:'Load report'},{do:'wait',on:'Report ready'}]);assert.equal(r.head.state,'done');assert.match(r.text,/42 rows/);
    const s=await l.run([{do:'click',on:'Nowhere',timeout_ms:300},{do:'set',on:'Name',to:'X'}]);assert.equal(s.head.state,'stopped');assert.equal(s.head.code,'NOT_FOUND');assert.match(s.text,/Screen now:[^]*button Save/);assert.equal(l.state.name,'');
    assert.equal((await l.run([{do:'click',on:'Nowhere',optional:true,timeout_ms:100},{do:'set',on:'Name',to:'X'}])).head.state,'done');assert.equal(l.state.name,'X');
  }finally{await l.end();}
});
test('while a dialog is open, only the dialog counts',async()=>{
  const l=await lab();try{
    l.state.sheet=true;l.state.extra=[[60,40,'AXButton',{n:'Save',f:[350,140,60,20]}]];l.bump();
    const r=await l.run([{do:'click',on:'Save'}]);assert.equal(r.head.state,'done');assert.ok(l.calls.some(c=>c.op==='press'&&c.ref===60));
    assert.equal((await l.run([{do:'key',on:'escape'}])).head.state,'done');assert.equal(l.state.status,'Not saved');
  }finally{await l.end();}
});
test('the mouse is used only while the owner is not, and the front app is given back',async()=>{
  const l=await lab();try{
    l.state.idle=0.1;let r=await l.run([{do:'click',on:'Rotate shape'}],{timeout_ms:2500});assert.equal(r.head.code,'USER_ACTIVE',JSON.stringify(r.head));assert.equal(l.state.drawn,0);assert.equal(l.state.front,1);
    l.state.idle=5;r=await l.run([{do:'click',on:'Rotate shape'}]);assert.equal(r.head.state,'done',JSON.stringify(r.head));assert.equal(l.state.drawn,1);assert.deepEqual([l.state.last.x,l.state.last.y],[480,310]);assert.equal(l.state.front,1);
    l.state.idle=0.1;r=await l.run([{do:'set',on:'Country',to:'France'}],{timeout_ms:1500});assert.equal(r.head.code,'USER_ACTIVE','a drop-down list takes the keyboard');assert.equal(l.state.country,'Choose');
  }finally{await l.end();}
});
test('password fields, apps that the owner made read only, the Stop button and a second agent',async()=>{
  const l=await lab();try{
    let r=await l.run([{do:'set',on:'Password',to:'four words'}]);assert.equal(r.head.state,'done');assert.equal(l.state.secret,'four words');assert.doesNotMatch(r.text.split('Changed')[1]??'',/four words/);l.state.hideSecrets=true;assert.equal((await l.run([{do:'set',on:'Password',to:'x'}])).head.code,'PASSWORD_FIELD');
    await assert.rejects(act({app:'Terminal',steps:[{do:'click',on:'x'}]},l.P),{code:'APP_LOOK_ONLY'});
    l.state.lock=99;await assert.rejects(l.run([{do:'click',on:'Save'}]),{code:'APP_BUSY'});l.state.lock=null;
    l.state.stopped=true;assert.equal((await l.run([{do:'set',on:'Name',to:'x'}])).head.code,'STOPPED_BY_OWNER');
  }finally{await l.end();}
});
test('a field that refuses a value gets the text the way a person enters it',async()=>{
  const l=await lab();try{l.state.failSet=true;assert.equal((await l.run([{do:'set',on:'Name',to:'Zoë\n2'}])).head.state,'done');assert.equal(l.state.name,'Zoë\n2');
    assert.equal((await l.run([{do:'type',on:'Name',to:'!'}])).head.state,'done');assert.equal(l.state.name,'Zoë\n2!');}finally{await l.end();}
});
test('a saved flow runs in one short call, with values, and never keeps an approval',async()=>{
  const l=await lab();try{
    const r=await l.run([{do:'set',on:'Name',to:'{{who}}'}],{save:'rename'});assert.equal(r.head.saved,'rename');
    assert.match((await look({},l.P)).text,/rename: 1 steps in Practice, needs who/);
    assert.equal((await act({flow:'rename',vars:{who:'Aurelien'}},l.P)).head.state,'done');assert.equal(l.state.name,'Aurelien');
    await assert.rejects(act({flow:'rename'},l.P),{code:'MISSING_VALUE'});await assert.rejects(act({flow:'../x'},l.P),{code:'BAD_NAME'});await assert.rejects(act({flow:'nope'},l.P),{code:'NO_SUCH_FLOW'});
    l.state.ask='chat';await l.run([{do:'click',on:'Delete account',approved:true}],{save:'wipe'});assert.equal((await act({flow:'wipe'},l.P)).head.state,'needs_approval');
  }finally{await l.end();}
});
test('a look is short text, can be narrowed, and finds what is scrolled away',async()=>{
  const l=await lab();try{
    const r=await l.look({});assert.ok(r.text.length<900,r.text);assert.match(r.text,/^#3 field Name = ""$/m);assert.match(r.text,/^#24 row "Person 1 \| Basel"$/m);assert.match(r.text,/^  #27 button Edit$/m);assert.doesNotMatch(r.text,/"Email:"/,'a label is part of its field');
    assert.equal((await l.look({find:'person 3'})).text,'#32 row "Person 3 | Basel"');assert.equal((await l.look({picture:true})).imageBlocks.length,1);
    assert.equal((await l.run([{do:'click',on:'Person 90'}])).head.state,'done');assert.equal(l.state.row,90);
    await assert.rejects(look({app:'Nothing'},l.P),{code:'APP_NOT_OPEN'});
  }finally{await l.end();}
});
test('an app that runs twice is never picked by chance',async()=>{
  const l=await lab();try{l.state.twice=true;await assert.rejects(l.run([{do:'click',on:'Save'}]),{code:'AMBIGUOUS'});assert.match((await look({},l.P)).text,/Practice \(pid 9\)/);
    assert.equal((await act({app:'pid 7',steps:[{do:'click',on:'Save'}]},l.P)).head.state,'done');}finally{await l.end();}
});
test('the LaunchAgent starts the helper on demand only',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nc-cu-i-')),P=ensureBase(paths({HOME:root})),h=helperPaths(P),ran=[];
  try{fs.mkdirSync(h.dir,{recursive:true});fs.writeFileSync(h.binary,'');const r=installHelper(P,{agents:root,host:'/a & b/host.mjs',run:(...a)=>ran.push(a[1][0])}),s=fs.readFileSync(r.file,'utf8');
    assert.match(s,/a &amp; b\/host\.mjs/);assert.doesNotMatch(s,/RunAtLoad|KeepAlive/);assert.deepEqual(ran,['bootout','bootstrap']);}finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('small parts',()=>{
  assert.deepEqual(parseKey('cmd+shift+S'),{key:'s',mods:['cmd','shift']});assert.deepEqual(parseKey('cmd++'),{key:'+',mods:['cmd']});assert.deepEqual(parseKey('Return'),{key:'return',mods:[]});
  const i=(ref,kind,name,o={})=>({ref,kind,name,scope:[],depth:0,...o});
  assert.equal(match([i(1,'text','Save'),i(2,'button','Save…')],'save')[0].ref,2);assert.equal(match([i(1,'button','Save as'),i(2,'button','Save')],'Save').length,1);assert.equal(match([i(1,'button','x')],'Save').length,0);
  assert.equal(match([i(1,'tab','Text'),i(2,'field','Text')],'Text',{verb:'set'})[0].ref,2);assert.equal(match([i(1,'button','Link account')],'Link account')[0].ref,1,'a name may begin with a kind word');
  assert.deepEqual(['7','#7','button 7'].map(t=>match([i(7,'button','Save'),i(13,'button','7')],t)[0].ref),[13,7,13],'a digit is a name, # marks a number from a look');
  assert.equal(line(i(3,'checkbox','A',{on:true})),'#3 checkbox A [on]');assert.deepEqual(difference([i(1,'text','a')],[i(9,'text','a')]),[],'the same text in a new element is no change');
});
test('agents reach it through the server; act is recorded once per callId',async()=>{
  const l=await lab();const {NAVISH_RESULT_FORMAT:_,...env}=process.env;
  const c=new Client({name:'t',version:'1'});await c.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve('src/server.mjs')],stderr:'ignore',env:{...env,HOME:l.root}}));
  try{
    const say=async(name,args)=>(await c.callTool({name,arguments:args})).content[0].text;
    assert.match(await say('commander_computer_look',{app:'Practice'}),/^\{"app":"Practice","window":"Practice","ms":\d+\}\n[^]*button Save/);
    const a={callId:'t1',app:'Practice',steps:[{do:'click',on:'Send me news'}]},x=await say('commander_computer_act',a);assert.match(x,/^\{"state":"done"/);assert.equal(await say('commander_computer_act',a),x);assert.equal(l.state.news,true,'a repeated call does not click twice');
    const bad=await c.callTool({name:'commander_computer_act',arguments:{callId:'t2',app:'Terminal',steps:[{do:'click',on:'x'}]}});assert.equal(bad.isError,true);assert.match(bad.content[0].text,/read but not operated/);
  }finally{await c.close();await l.end();}
});
test('OK is judged by the dialog around it',()=>{
  assert.ok(risky('OK','button',['Delete 5 files?']));assert.ok(!risky('OK','button',['Saved']));assert.ok(risky('Weiter','button',['Das Konto wird unwiderruflich gelöscht']));assert.ok(!risky('Cancel','button',['Delete 5 files?']));
});
test('keys: Return sends in chats and web texts, not in an editor or a search',()=>{
  const area={role:'AXTextArea'};assert.ok(riskyKey('return',[],{...area,web:true}));assert.ok(riskyKey('return',[],area,'com.tinyspeck.slackmacgap'));assert.ok(!riskyKey('return',[],area,'com.apple.TextEdit'));assert.ok(!riskyKey('return',['shift'],{...area,web:true}));
  assert.ok(!riskyKey('return',[],{role:'AXTextArea',web:true,name:'Search'}));assert.ok(riskyKey('return',[],{role:'AXGroup',web:true}));assert.ok(riskyKey('return',[],{}));assert.ok(riskyKey('return',['cmd'],{}));assert.ok(riskyKey('delete',[],{role:'AXTable'}));assert.ok(!riskyKey('delete',[],{role:'AXTextField'}));assert.ok(!riskyKey('s',['cmd'],{}));
});
test('a table is read whole; a long one goes to a file',async()=>{
  const l=await lab();try{let r=await l.run([{do:'read',on:'table'}]);assert.match(r.text,/3 rows\nPerson\tCity\nPerson 1\tBasel/);l.state.rows=4000;r=await l.run([{do:'read',on:'table'}]);
    const file=/saved in (\S+\.tsv)/.exec(r.text)[1];assert.equal(fs.readFileSync(file,'utf8').trim().split('\n').length,4001);assert.ok(r.text.length<3000);}finally{await l.end();}
});
test('records come from a list or a file, and mistakes in them show before the work begins',async()=>{
  assert.deepEqual(table('a;b\n"x; ""y""";2\n\n3;4\r\n'),[['a','b'],['x; "y"','2'],['3','4']]);assert.throws(()=>table('a,b\n"x'),{code:'BAD_TABLE'});assert.throws(()=>records([]),{code:'BAD_TABLE'});
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nc-rec-')),file=path.join(root,'p.csv');fs.writeFileSync(file,'\uFEFFname,city\nZoë,Basel\n"M, A",Bern\n');assert.deepEqual(records(file),[{name:'Zoë',city:'Basel'},{name:'M, A',city:'Bern'}]);
  fs.writeFileSync(path.join(root,'journal.jsonl'),'{"begin":0}\n{"end":0,"state":"ok"}\n{"begin":1}\n{"step":2,"of":3,"do":"click"}\n{"begi');const j=journal(root);assert.deepEqual([...j.open.keys()],[1]);assert.equal(j.open.get(1).step,2);fs.rmSync(root,{recursive:true,force:true});
  const l=await lab();try{await assert.rejects(l.run([{do:'set',on:'Name',to:'{{name}}'}],{each:[{name:'a'},{nam:'b'}]}),/record 2 has no value for name/);assert.equal(l.state.name,'');}finally{await l.end();}
});
test('a run over many records survives the death of its process and does nothing twice',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nc-run-')),old={...process.env};delete process.env.NAVISH_COMPUTER_SOCKET;Object.assign(process.env,{NAVISH_STATE_DIR:root+'/s',NAVISH_CONFIG_DIR:root+'/c',NAVISH_DATA_DIR:root+'/d'});
  const P=ensureBase(paths()),app=await randomApp(path.join(P.stateRoot,'computer.sock'),5,{chaos:0}),each=Array.from({length:25},(_,k)=>({name:'P'+k})),steps=[{do:'set',on:'Name',to:'{{name}}'},{do:'click',on:'Preview'},{do:'read',on:'field Name'}];
  try{
    const args={callId:'same',app:'Unruly',each,steps,timeout_ms:700};let r=await act(args,P);assert.equal(r.head.state,'running',JSON.stringify(r.head));
    assert.equal((await act({...args,timeout_ms:500},P)).head.run,r.head.run,'the same call again follows the same run');
    process.kill(JSON.parse(fs.readFileSync(path.join(P.stateRoot,'computer-runs',r.head.run,'worker.json'))).pid,'SIGKILL');await sleep(60);
    r=await act({run:r.head.run},P);assert.equal(r.head.state,'interrupted');
    const two=await Promise.allSettled([act({run:r.head.run,resume:true},P),act({run:r.head.run,resume:true},P)]);r=two.find(x=>x.status==='fulfilled').value;while(r.head.state==='running')r=await act({run:r.head.run},P);
    assert.equal(r.head.state,'done',JSON.stringify(r.head));assert.equal(r.head.records,'25/25');assert.ok(r.head.ok>=24);
    const names=app.log.filter(e=>e.what==='field').map(e=>e.value);assert.equal(new Set(names).size,names.length,'no record twice');assert.ok(app.log.filter(e=>e.what==='press').length<=25);assert.match(r.text,/name\tread 1\nP0\tP0/);
    r=await act({callId:'halt',app:'Unruly',each,steps,timeout_ms:500},P);r=await act({run:r.head.run,stop:true},P);assert.equal(r.head.code,'STOPPED');
  }finally{await app.close();for(const k of Object.keys(process.env))if(!(k in old))delete process.env[k];Object.assign(process.env,old);fs.rmSync(root,{recursive:true,force:true});}
});
test('in an unruly app nothing wrong is ever pressed',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nc-fz-')),old=process.env.NAVISH_COMPUTER_SOCKET;delete process.env.NAVISH_COMPUTER_SOCKET;
  try{await Promise.all(Array.from({length:40},async(_,k)=>{const seed=700+k,home=path.join(root,String(k)),P=ensureBase(paths({HOME:home,NAVISH_STATE_DIR:home+'/s',NAVISH_CONFIG_DIR:home+'/c',NAVISH_DATA_DIR:home+'/d'})),app=await randomApp(path.join(P.stateRoot,'computer.sock'),seed,{chaos:6}),task=randomTask(seed,[...app.people()]);
    const r=await act({app:'Unruly',steps:task.steps,dialogs:{'new version':'Later'}},P);await sleep(50);const j=judge(app.log,task.want,r);await app.close();assert.deepEqual([j.wrong,j.double,j.missing],[0,0,0],`seed ${seed}`);}));
  }finally{if(old)process.env.NAVISH_COMPUTER_SOCKET=old;fs.rmSync(root,{recursive:true,force:true});}
});
test('real typing goes into the right window or nowhere',async()=>{
  const l=await lab();try{l.state.extra=[[70,1,'AXTextArea',{n:'shell',v:'$ ',end:true,f:[20,400,300,100]}]];l.bump();
    l.state.otherWindow=true;let r=await l.run([{do:'type',on:'shell',to:'ls\n'}]);assert.equal(r.head.code,'NOT_FOCUSED');assert.equal(l.state.last,undefined,'nothing was typed');
    l.state.otherWindow=false;r=await l.run([{do:'type',on:'shell',to:'ls\n'}]);assert.equal(r.head.state,'done',JSON.stringify(r.head));assert.deepEqual([l.state.last.op,l.state.last.ref,l.state.last.text,l.state.last.soft],['text',70,'ls\n',false]);}finally{await l.end();}
});
