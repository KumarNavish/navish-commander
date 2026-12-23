import net from 'node:net';import {execFile} from 'node:child_process';
/** Computer use inside web pages, with a real Chrome that has an empty profile. Without a Chrome on this computer only the small parts are tested. */
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {setTimeout as sleep} from 'node:timers/promises';
import {findChrome,startChrome} from './fixtures/chrome.mjs';import {startApp} from './fixtures/web-app.mjs';
import {act,look,pageOf,stepsOf} from '../runtime/app/src/computer.mjs';import {ego,serve} from '../runtime/app/src/web-hands.mjs';import {ensureBase,paths} from '../runtime/app/src/config.mjs';
const skip=findChrome()?false:'no Chrome on this computer';
async function lab(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nc-web-')),socket=path.join(root,'w.sock'),chrome=await startChrome(),app=await startApp(),s=serve({socket,browser:chrome});assert.ok(await s.ready);
  process.env.NAVISH_WEB_SOCKET=socket;process.env.NAVISH_COMMANDER_HOME=root;const P=ensureBase({...paths(),stateRoot:root,configRoot:root,dataRoot:root});
  return {root,P,app,s,run:(steps,more={})=>act({app:'web',steps,...more},P),at:(p,steps,more={})=>act({app:app.url+p,steps,...more},P),look:a=>look(a,P),
    log:async()=>{const t=s.pages.tabs.sort((a,b)=>b.used-a.used)[0];return JSON.parse((await t.raw.cdp('Runtime.evaluate',{expression:'JSON.stringify([...document.querySelectorAll("#log p")].map(p=>p.textContent))',returnByValue:true})).result.value);},
    end:async()=>{s.stop();await s.done;await chrome.close();await app.stop();delete process.env.NAVISH_WEB_SOCKET;delete process.env.NAVISH_COMMANDER_HOME;fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}};
}
const ok=r=>{assert.equal(r.head.state,'done',JSON.stringify(r.head)+'\n'+r.text);return r;};
test('steps can be plain lines',()=>{
  assert.deepEqual(stepsOf('// a note\nName = Zoë\nType = Invoice\nOpen until =\nNotes += "a\\nb"\nQty in "Apples" = 3\nclick Edit in "Zoë"\ntry click Accept all\nwait gone Loading\nwait Total = 5\npress cmd+s\npress Save\ndrag A -> B\nread table\nopen https://x.ch/?a=b\nscroll\nset Name = x\n#12 = y'),[
    {do:'set',on:'Name',to:'Zoë'},{do:'set',on:'Type',to:'Invoice'},{do:'set',on:'Open until',to:''},{do:'type',on:'Notes',to:'a\nb'},{do:'set',on:'Qty',to:'3',in:'Apples'},{do:'click',on:'Edit',in:'Zoë'},{do:'click',on:'Accept all',optional:true,timeout_ms:1500},
    {do:'wait',on:'Loading',gone:true},{do:'wait',on:'Total = 5'},{do:'key',on:'cmd+s'},{do:'click',on:'Save'},{do:'drag',on:'A',to:'B'},{do:'read',on:'table'},{do:'open',on:'https://x.ch/?a=b'},{do:'scroll'},{do:'set',on:'Name',to:'x'},{do:'set',on:'#12',to:'y'}]);
  for(const bad of ['Save','','type x','drag A'])assert.throws(()=>stepsOf(bad),e=>/BAD_/.test(e.code));
});
test('an address or "web" means a page, everything else a Mac app',()=>{
  assert.deepEqual(['https://a.ch/x','www.sbb.ch','sbb.ch/en','localhost:3000','web','web sbb.ch','browser','ego browser'].map(pageOf),[{url:'https://a.ch/x'},{url:'https://www.sbb.ch'},{url:'https://sbb.ch/en'},{url:'http://localhost:3000'},{},{name:'sbb.ch'},{},{}]);
  for(const app of ['Notes','com.apple.Notes','Google Chrome','T3 Code','Webex','pid 12','ego lite',undefined])assert.equal(pageOf(app),null,app);
});
test('pages of a crashed helper are closed; pages of the owner and of another living version stay',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nc-ego-')),socket=path.join(dir,'web-new.sock'),other=net.createServer(()=>{});await new Promise(ok=>other.listen(path.join(dir,'web-old.sock'),ok));
  fs.writeFileSync(path.join(dir,'web-old.sock.space'),'Commander living');const finished=[],spaces=[['Commander crashed','agent'],['Commander living','agent'],['Commander shown','agentDelegatedToUser'],['Taxes','user'],['Other work','agent']].map(([name,ownership])=>({name,ownership}));
  const page={label:'p1',cdp:async()=>({}),events:async()=>[],close:async()=>{}},space=name=>({page:()=>page,newPage:async()=>page,tabs:async()=>[],finish:async()=>{finished.push(name);}}),api={listTaskSpaces:async()=>spaces,useTaskSpace:async n=>space(n),createTaskSpace:async n=>space(n)};
  try{const b=ego(api,{socket});await b.newTab();assert.deepEqual(finished,['Commander crashed']);assert.match(fs.readFileSync(socket+'.space','utf8'),/^Commander \d/);await b.close();assert.ok(!fs.existsSync(socket+'.space'));
    finished.length=0;fs.rmSync(path.join(dir,'web-old.sock.space'));await ego(api,{socket}).newTab();assert.deepEqual(finished,[],'while a version without a name lives, nothing is closed');
  }finally{other.close();fs.rmSync(dir,{recursive:true,force:true});}
});
test('one call works every kind of control on a page',{skip},async()=>{
  const l=await lab();try{const f=path.join(l.root,'letter.pdf');fs.writeFileSync(f,'x');
    ok(await l.at('/widgets',`Name = Zoë\nCountry = Switzerland\nStation = Zürich HB\nDark mode = on\nAttachment = ${f}\nMessage = Dear all,\\nsee you soon\nBirthday = 24.12.2026\nVolume = 70\nAmount = 1234567\nclick Div button\nclick Late button\nInner field = deep\nclick Inner button\nShadow field = dark\nclick Shadow button\nclick link Slotted offer\nhover Products\nclick Hidden offer\ndrag Parcel -> Shelf\nclick drawn area\nclick Remove in "Call Anna"\nBuy milk = on\nclick Far away`));
    assert.deepEqual(await l.log(),['country Switzerland','station Zürich HB','dark true','file letter.pdf','date 2026-12-24','volume 70','div clicked','late clicked','inner deep','shadow dark','slotted','offer','dropped parcel','canvas true','removed Call Anna','far clicked']);
    const r=await l.run('read field Message\nread field Amount\nread Hello');assert.match(r.text,/Dear all,\n+see you soon/);assert.match(r.text,/1'234'567/);assert.match(r.text,/Hello Zoë/);
    ok(await l.run([{do:'right_click',on:'Right click me'},{do:'type',on:'Name',to:' Meier'}]));assert.match((await l.run('read Hello')).text,/Zoë Meier/);assert.equal((await l.log()).at(-1),'context');
    const miss=await l.run('Country = Atlantis');assert.equal(miss.head.code,'NOT_FOUND');assert.match(miss.head.why,/Austria \| Germany \| Switzerland/);
    const offer=ok(await l.run('Station = Zü'));assert.match(offer.text,/the list offers: Zürich HB \| Zürich Flughafen/);
  }finally{await l.end();}
});
test('dialogs of the browser, new tabs and downloads do not stop the work',{skip},async()=>{
  const l=await lab();try{
    const r=ok(await l.at('/widgets','click Delete account'));assert.match(r.text,/dialog "Delete everything\?"/);
    ok(await l.run('click Cancel\nclick Delete account\nclick OK\nclick Rename\nanswer = Fresh\nclick OK'));assert.deepEqual(await l.log(),['kept','deleted','renamed Fresh']);
    ok(await l.run('click Delete account\nclick Far away',{dialogs:{'delete everything':'Cancel'}}));assert.deepEqual((await l.log()).slice(-2),['kept','far clicked']);
    const d=ok(await l.run('click Download'));assert.match(d.text,/a download began: file.csv/);
    const n=ok(await l.run('click Open report\nread heading Report'));assert.match(n.text,/opened a new page, "Report"/);assert.match(n.text,/Report 7/);assert.match(n.head.app,/ 2$/);
    ok(await l.run('click Close report\nclick Far away'));assert.equal((await l.log()).at(-1),'far clicked','the work goes on in the first page');
  }finally{await l.end();}
});
test('a step never acts on a page that is about to be replaced',{skip},async()=>{
  const l=await lab();try{
    const a=ok(await l.at('/list','click Next\nclick Next\nclick Next\nread heading Page'));assert.match(a.text,/Page 4/);assert.deepEqual(l.app.seen.filter(x=>x.includes('/list?')),['GET /list?p=2','GET /list?p=3','GET /list?p=4']);
    const b=ok(await l.at('/spa','click Next\nclick Next\nclick Next\nread heading Page'));assert.match(b.text,/Page 4/,'also when the page only loads data');assert.deepEqual(l.app.seen.filter(x=>x.includes('/data')),['GET /data?p=2','GET /data?p=3','GET /data?p=4']);
    const c=ok(await l.at('/form','Name = Ann\nPro = on\nclick Save'));assert.match(c.text,/Ann \/ pro/);
    assert.match(ok(await l.run('open back\nopen forward\nread heading Saved')).text,/Saved/);
  }finally{await l.end();}
});
test('what is covered is not pressed, and equal buttons are told apart by their card',{skip},async()=>{
  const l=await lab();try{
    const blocked=await l.at('/shop',[{do:'click',on:'Checkout',timeout_ms:300}]);assert.equal(blocked.head.code,'COVERED');assert.match(blocked.head.why,/privacy/);
    ok(await l.run('click Accept all\nclick Add to cart in "Bread"\nclick Add to cart in "Cheese"\nclick Checkout\nclick Checkout\nwait ordered 2'));assert.deepEqual(await l.log(),['added Bread','added Cheese','ordered 2']);
    const two=await l.run('click Add to cart');assert.equal(two.head.code,'AMBIGUOUS');
    const t=Date.now();ok(await l.run('try click Accept all\nclick Checkout\nclick Cancel'));assert.ok(Date.now()-t<1300,'what is optional is not waited for');
    const s=await l.look({app:'web'}),n=/#(\d+) button Add to cart/.exec(s.text)[1];ok(await l.run([{do:'click',on:'#'+n}]));assert.equal((await l.log()).at(-1),'added Apples');
    await l.at('/shop','open reload');assert.equal((await l.run([{do:'click',on:'#'+n,timeout_ms:300}])).head.code,'NOT_FOUND','a number is not good for another page');
  }finally{await l.end();}
});
test('words are understood as a person means them',{skip},async()=>{
  const l=await lab();try{
    assert.equal((await l.at('/search','click button Search')).head.code,'AMBIGUOUS','two equal buttons, and nothing tells which');
    ok(await l.run('Search = trains\nWhere = Title\nclick Search\nclick Go in "Leave"'));assert.deepEqual(await l.log(),['found trains title','leave']);
    const none=await l.run([{do:'click',on:'Go',in:'Nowhere',timeout_ms:200}]);assert.equal(none.head.code,'NOT_FOUND');
  }finally{await l.end();}
});
test('two agents have pages of their own; the page stays as it is between calls',{skip},async()=>{
  const l=await lab();try{
    ok(await l.at('/form','Name = first',{window:'one'}));ok(await l.at('/form','Name = second',{window:'two'}));
    assert.match((await l.look({app:l.app.url+'/form',window:'one'})).text,/Name = "first"/);assert.match((await l.look({app:'web two'})).text,/Name = "second"/);
    const both=await Promise.all([l.run('Name = a\nPro = on',{app:'web one'}),l.run('Name = b\nFree = on',{app:'web two'})]);both.forEach(ok);
    // More names than there is room for: the page unused for longest gives way, also when all come at once.
    (await Promise.all(Array.from({length:12},(_,k)=>l.at('/form','Name = '+k,{window:'many'+k})))).forEach(ok);assert.ok(l.s.pages.tabs.length<=7,String(l.s.pages.tabs.length));ok(await l.at('/form','Name = a',{window:'one'}));ok(await l.at('/form','Name = b',{window:'two'}));
    await assert.rejects(l.look({app:'web three'}),e=>e.code==='NO_PAGE'&&/one, two|two, one|one|two/.test(e.message));
    await assert.rejects(l.look({app:'http://127.0.0.1:1/'}),e=>e.code==='PAGE_NOT_LOADED');
    const p=await l.look({app:'web one',picture:true});assert.equal(p.imageBlocks[0].mimeType,'image/jpeg');assert.ok(p.imageBlocks[0].data.length>2000);
    const size=b=>{for(let i=2;i<b.length;){const m=b[i+1],n=b.readUInt16BE(i+2);if(m>=0xC0&&m<=0xC3)return [b.readUInt16BE(i+7),b.readUInt16BE(i+5)];i+=2+n;}};const [w,h]=size(Buffer.from(p.imageBlocks[0].data,'base64'));assert.equal(w,1200);assert.ok(h>500&&h<1000,'the whole page, only smaller: '+h);
  }finally{await l.end();}
});
test('limits of the owner hold for pages, and an agent never answers the permission question of an agent',{skip},async()=>{
  const l=await lab();try{const port=new URL(l.app.url).port,policy=path.join(l.root,'computer.json');
    const at=(host,steps)=>act({app:`http://${host}:${port}/approve`,steps},l.P);
    for(const who of ['claude.ai']){const r=await at(who,'click Allow once');assert.equal(r.head.code,'OWNERS_ANSWER');}ok(await at('example.org','click Allow once'));
    fs.writeFileSync(policy,JSON.stringify({ask:'chat',hideSecrets:true,block:['bank.example'],lookOnly:['read.example']}));
    await assert.rejects(at('bank.example','click Send'),e=>e.code==='APP_BLOCKED');await assert.rejects(at('read.example','click Send'),e=>e.code==='APP_LOOK_ONLY');
    const led=await act({app:`http://example.org:${port}/approve`,steps:[{do:'click',on:'To the read only page'},{do:'read',on:'The agent wants'},{do:'click',on:'Deny'}]},l.P);assert.equal(led.head.code,'APP_LOOK_ONLY','a click led there: '+JSON.stringify(led));assert.equal(led.head.steps,'2/3','reading is fine');assert.ok(!(await l.log()).includes('denied'));
    assert.equal((await at('example.org','click Send')).head.state,'needs_approval');ok(await at('example.org',[{do:'click',on:'Send',approved:true}]));
    assert.equal((await l.at('/form','Password = x')).head.code,'PASSWORD_FIELD');fs.rmSync(policy);
    const p=ok(await l.at('/form','Password = secret-1'));assert.doesNotMatch(p.text,/secret-1/);assert.doesNotMatch((await l.look({app:'web'})).text,/secret-1/);
  }finally{await l.end();}
});
test('Stop in the menu bar of the Mac helper holds for pages too, also in the middle of the work',{skip},async()=>{
  const l=await lab();let stop=false;const helper=net.createServer(s=>s.on('data',d=>{for(const _ of String(d).trim().split('\n'))s.write(JSON.stringify(stop?{id:1,ok:false,code:'STOPPED_BY_OWNER',error:'the owner pressed Stop'}:{id:1,ok:true})+'\n');}));
  await new Promise(done=>helper.listen(path.join(l.root,'computer.sock'),done));
  try{ok(await l.at('/widgets','click Div button'));const p=l.run([{do:'click',on:'Div button'},{do:'wait',on:'never there',timeout_ms:400,optional:true},{do:'wait',on:'x',timeout_ms:400,optional:true},{do:'click',on:'Far away'}]);await sleep(200);stop=true;const r=await p;assert.equal(r.head.code,'STOPPED_BY_OWNER',JSON.stringify(r));assert.ok(!(await l.log()).includes('far clicked'));
    await assert.rejects(l.run('click Far away'),e=>e.code==='STOPPED_BY_OWNER');}finally{helper.close();await l.end();}
});
test('records run in several pages at once; after a crash nothing is done twice',{skip},async()=>{
  const l=await lab();try{
    const each=Array.from({length:24},(_,k)=>({name:'P'+k,plan:k%2?'Pro':'Free'})),steps='Name = {{name}}\n{{plan}} = on\nclick Save\nread Saved';
    const count=()=>l.app.saved.reduce((m,x)=>m.set(x,(m.get(x)??0)+1),new Map());
    let r=await l.at('/form',steps,{each,parallel:4,callId:'web-1'});assert.equal(r.head.ok,24,JSON.stringify(r));assert.equal(count().size,24);assert.ok([...count().values()].every(n=>n===1));assert.ok(l.app.most>=3,'really at the same time: '+l.app.most);
    assert.equal(l.s.pages.tabs.length,0,'the pages of a finished run close');l.app.saved.length=0;const p=l.at('/form',steps,{each,parallel:4,callId:'web-2',timeout_ms:30000});p.catch(()=>{});
    let dir;for(let k=0;k<300;k++){dir=fs.readdirSync(path.join(l.root,'computer-runs')).map(d=>path.join(l.root,'computer-runs',d)).sort((a,b)=>fs.statSync(b).birthtimeMs-fs.statSync(a).birthtimeMs)[0];if(l.app.saved.length>=6)break;await sleep(10);}
    process.kill(JSON.parse(fs.readFileSync(path.join(dir,'worker.json'),'utf8')).pid,'SIGKILL');const cut=await p;assert.equal(cut.head.state,'interrupted',JSON.stringify(cut.head));
    r=await act({run:path.basename(dir),resume:true},l.P);assert.equal(r.head.state,'done',JSON.stringify(r));assert.ok(r.head.notOk>=1&&r.head.notOk<=4);assert.equal(r.head.ok+r.head.notOk,24);assert.ok([...count().values()].every(n=>n===1),'nothing twice');assert.ok(count().size>=r.head.ok);
    // Six agents take the same interrupted run up at the same moment, each in a process of its own.
    l.app.saved.length=0;const q=l.at('/form',steps,{each,parallel:2,callId:'web-3',timeout_ms:30000});q.catch(()=>{});let dir3;for(let k=0;k<400;k++){dir3=fs.readdirSync(path.join(l.root,'computer-runs')).map(d=>path.join(l.root,'computer-runs',d)).sort((a,b)=>fs.statSync(b).birthtimeMs-fs.statSync(a).birthtimeMs)[0];if(l.app.saved.length>=4)break;await sleep(10);}
    process.kill(JSON.parse(fs.readFileSync(path.join(dir3,'worker.json'),'utf8')).pid,'SIGKILL');assert.equal((await q).head.state,'interrupted');
    const code=`const {act}=await import(${JSON.stringify(new URL('../runtime/app/src/computer.mjs',import.meta.url).href)});const at=Number(process.argv[1]);await new Promise(ok=>setTimeout(ok,at-Date.now()));const r=await act({run:${JSON.stringify(path.basename(dir3))},resume:true,timeout_ms:20000},${JSON.stringify(l.P)});console.log(JSON.stringify(r.head));process.exit()`;
    const start=String(Date.now()+1500),heads=await Promise.all(Array.from({length:6},()=>new Promise(ok=>execFile(process.execPath,['--no-warnings','--input-type=module','-e',code,start],(e,out,err)=>ok(out||String(e)+err)))));
    for(const h of heads)assert.match(h,/"state":"done"/);assert.ok([...count().values()].every(n=>n===1),'one worker only: '+JSON.stringify([...count()].filter(([,n])=>n>1)));
    await assert.rejects(act({app:'Notes',steps,each,parallel:2},l.P),e=>e.code==='BAD_REQUEST');
  }finally{await l.end();}
});
