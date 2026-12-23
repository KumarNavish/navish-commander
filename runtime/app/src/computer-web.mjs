/**
 * Web pages as one more app: the same steps, names, numbers, records and flows as in Mac apps, done by web-hands.mjs inside the page.
 * "app" is an address ("https://sbb.ch"), or "web" for the page that is already open. The page works behind everything else, with the owner's sign-ins.
 */
import crypto from 'node:crypto';import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';import {fileURLToPath,pathToFileURL} from 'node:url';import {setTimeout as sleep} from 'node:timers/promises';
import {ACTIVE,Run,dial,digest,fail,helperPaths,line,match,on,one,pageOf,parseKey,parseTarget,plain,q} from './computer.mjs';
import {discoverEgoExecutable} from './ego-bridge.mjs';
const HANDS=fileURLToPath(new URL('./web-hands.mjs',import.meta.url)),PAGE=fileURLToPath(new URL('../web/page.js',import.meta.url));
const sourceId=()=>crypto.createHash('sha256').update(fs.readFileSync(HANDS)).update(fs.readFileSync(PAGE)).digest('hex').slice(0,8);
export const webSocket=P=>process.env.NAVISH_WEB_SOCKET||path.join(P.stateRoot,`web-${sourceId()}.sock`);
export async function connect(P){
  const socket=webSocket(P);try{return await dial(socket);}catch{/* not running yet */}
  if(process.env.NAVISH_WEB_SOCKET)throw fail('HELPER_NOT_RUNNING','The web helper does not run at '+socket);
  const exe=process.env.NAVISH_EGO_COMMAND||discoverEgoExecutable();if(!fs.existsSync(exe))throw fail('NO_BROWSER','web pages need the browser ego lite, and it is not installed. Open the page in another browser and use that app');
  fs.mkdirSync(P.stateRoot,{recursive:true,mode:0o700});const log=path.join(P.stateRoot,'web-hands.log'),out=fs.openSync(log,'w',0o600);
  const c=spawn(exe,['nodejs'],{detached:true,stdio:['pipe',out,out]});let ended=false;c.on('error',()=>{ended=true;});c.on('exit',()=>{ended=true;});c.stdin.on('error',()=>{});
  c.stdin.end(`const {main}=await import(${JSON.stringify(pathToFileURL(HANDS).href)});await main({createTaskSpace,useTaskSpace,listTaskSpaces},${JSON.stringify({socket})});`);c.unref();fs.closeSync(out);
  for(const end=Date.now()+15000;Date.now()<end;){try{const s=await dial(socket);c.stdin.destroy?.();return s;}catch{if(ended){await sleep(150);try{return await dial(socket);}catch{throw fail('HELPER_NOT_RUNNING','ego lite did not start the web helper: '+fs.readFileSync(log,'utf8').trim().slice(-300));}}await sleep(15);}}
  throw fail('HELPER_NOT_RUNNING','ego lite did not start the web helper in time');
}
const ACTS=new Set(['press','set','hold','slide','check','choose','drop','mouse','file','text','key']);
const letters=s=>String(s).replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
/** The owner's own limits in computer.json hold for pages too. */
const rules=P=>{let j={};try{j=JSON.parse(fs.readFileSync(helperPaths(P).policy,'utf8'));}catch{/* no limits */}const low=l=>(l??[]).map(x=>String(x).toLowerCase());return {ask:j.ask,secrets:!!j.hideSecrets,block:low(j.block),look:low(j.lookOnly),words:low(j.blockWords).map(letters).filter(Boolean)};};

export class WebRun extends Run{
  async start(P){
    this.web=true;this.P=P;this.rules=rules(P);this.mode=this.rules.ask;this.notes=[];
    // Stop in the menu bar of the Mac helper holds here as well.
    // A click can lead to a page that is read only for agents. So the page of the last look is judged before each action, and not only at the beginning.
    const ask=this.h.ask.bind(this.h);this.h.ask=async(op,a={})=>{if(ACTS.has(op)&&a.action!=='show'){if((op==='key'||op==='text')&&this.rules.look.length)await this.see();this.allowed(true);}return ask(op,a);};
    this.sign=await dial(helperPaths(P).socket).then(s=>{s.on('error',()=>{});let rest='',wait=[];s.setEncoding('utf8');s.on('data',d=>{rest+=d;let i;while((i=rest.indexOf('\n'))>=0){const m=JSON.parse(rest.slice(0,i));rest=rest.slice(i+1);wait.shift()?.(m);}});s.on('close',()=>{for(const w of wait)w({ok:true});wait=[];this.sign=null;});
      return {ask:()=>new Promise(ok=>{wait.push(ok);s.write('{"op":"begin","id":1}\n');}),close:()=>s.destroy()};}).catch(()=>null);
    await this.stopped();
  }
  async stopped(){const r=await this.sign?.ask();if(r&&!r.ok)throw fail(r.code,r.error);}
  end(){this.sign?.close();}
  allowed(write){const h=(()=>{try{return new URL(this.page.url).hostname.toLowerCase();}catch{return '';}})(),is=l=>l.some(x=>h===x||h.endsWith('.'+x)),r=this.rules;
    if(is(r.block)||r.words.some(w=>letters(this.page.url+' '+this.page.title).includes(w)))throw fail('APP_BLOCKED','the owner closed this page for agents');if(write&&is(r.look))throw fail('APP_LOOK_ONLY','this page is read only for agents, by the owner\'s setting');}
  async use(app,{write=true,fresh=false}={}){
    const p=pageOf(app);if(!p)throw fail('BAD_STEP',`"${app}" is a Mac app; use a call of its own for it`);
    this.page=await this.h.ask('page',{...p,name:p.name??(p.url?this.name:this.name||undefined),who:this.who,fresh,timeoutMs:Math.min(6000,this.left())});
    this.pid=1;this.app={name:'web '+this.page.page};this.opened||=this.page.opened;this.items=[];this.allowed(write);return true;
  }
  async see(){
    const t=await this.h.ask('tree');this.seq=t.seq;this.windows=t.windows;this.cut=t.truncated;Object.assign(this.page,{url:t.url,title:t.title});if(t.page&&t.page!==this.page.page){this.page.page=t.page;this.app={name:'web '+t.page};}this.allowed(false);
    let items=digest(t);for(const i of items)if(i.kind==='text'||i.kind==='heading')i.bare=true;
    // The text that lies on a link is the name of the link.
    const on_=items.filter(i=>i.f&&(i.kind==='link'||i.kind==='button')&&i.name.length>8);if(on_.length)items=items.filter(i=>!(i.kind==='text'||i.kind==='heading')||!i.f||!on_.some(l=>i.f[0]>=l.f[0]-1&&i.f[1]>=l.f[1]-1&&i.f[0]+i.f[2]<=l.f[0]+l.f[2]+1&&i.f[1]+i.f[3]<=l.f[1]+l.f[3]+1&&l.name.includes(i.name)));
    const w=this.rules.words;if(w.length)items=items.filter(i=>!w.some(x=>letters(`${i.name} ${i.value??''}`).includes(x)));
    if(items[0]?.kind==='page')items[0].top=true;items.doc=Math.floor(t.seq/1e7);items.tab=this.page.page;this.seen=Date.now();return this.items=items;
  }
  async seePixels(){return [];}
  async quiet(){}async toFront(){}async giveBack(){}
  async change(ms,quietMs=0){const r=await this.h.ask('wait',{since:this.seq,quietMs,timeoutMs:Math.max(1,Math.min(ms,this.left()))});return r.changed;}
  async settled(s,{last}){
    // Filling a form needs no pause. The next step looks for its target by itself and waits until it can be used.
    if(s.do==='wait'||s.do==='read'||s.do==='set'&&!last)return;
    const r=await this.h.ask('settle',{since:this.seq,last});this.notes.push(...r.notes??[]);if(r.page){this.app={name:'web '+r.page};this.page={...this.page,page:r.page};}
  }
  async rest(){}
  /** A new document has nothing in common with the old one. */
  moved(before){return !before.length||before.doc!==undefined&&this.items.doc!==before.doc||before.tab!==undefined&&before.tab!==this.page.page;}
  /** What can be seen comes first; what is further down the page fits as well and is brought into view before it is used. */
  async find(target,{verb='click',within,to,timeout=5000,optional=false}={}){
    const end=Date.now()+Math.min(timeout,this.left()),t=parseTarget(target);let items=verb==='set'&&this.filling&&Date.now()-this.seen<3000?this.items:null;
    for(;;){
      const cached=!!items;items??=await this.see();
      let found=[];for(const pool of t.ref?[items]:[items.filter(i=>!i.out&&!i.cov),items.filter(i=>!i.out),items]){found=match(pool,t,{verb,within,to});if(found.length)break;}
      // "Plan = Pro" for a group of round buttons with the title Plan.
      if(!found.length&&typeof to==='string'&&!t.ref)found=items.filter(i=>(i.kind==='radio'||i.kind==='checkbox')&&i.group&&plain(i.group).replace(/\s*[:*]$/,'')===t.name&&plain(i.name)===plain(to)).map(i=>({...i,member:true}));
      const i=this.pick(found,target,verb);
      if(i&&(!cached||found.length===1&&!i.off))return i;
      if(cached){items=null;continue;}
      if(!found.length&&await this.surprise()){items=null;continue;}
      const rest=Math.min(end-Date.now(),this.left());if(rest<=0){if(optional)return null;this.missing(found,target,within);}
      // What may be missing is not waited for while nothing on the page moves.
      if(!await this.change(Math.min(rest,optional?300:1000))&&optional&&!found.length)return null;items=null;
    }
  }
  /** Of two equal buttons, the one in the form that was just filled in is meant. */
  pick(found,target,verb){try{return super.pick(found,target,verb);}catch(e){const own=this.form&&verb==='click'?found.filter(i=>!i.off&&i.form===this.form&&i.kind==='button'):[];if(e.code==='AMBIGUOUS'&&own.length===1)return own[0];throw e;}}
  /** Checks of the page fail before anything was done, so the step can look again and try again. */
  async step(s){
    await this.stopped();const end=Date.now()+Math.min(s.timeout_ms??5000,this.left());
    for(;;)try{const r=await this.once(s);this.filling=s.do==='set';return r;}catch(e){this.filling=false;if(!/^(STALE_REF|COVERED|DISABLED)$/.test(e.code)||Date.now()>=end)throw e;if(e.code!=='STALE_REF')await this.change(100);}
  }
  secret(i){if(i.secret&&this.rules.secrets)throw fail('PASSWORD_FIELD','password fields are left to the owner');}
  async open(s){
    if(/^(back|forward|reload)$/i.test(s.on??'')){this.allowed(true);await this.h.ask('go',{to:s.on.toLowerCase()});await this.see();return `now ${this.page.url}`;}
    const p=pageOf(s.app??s.on)??(s.on&&!/\s/.test(s.on)&&/\./.test(s.on)?{url:'https://'+s.on}:null);if(!p)throw fail('BAD_STEP','here open needs a web address, back, forward or reload');
    if(!p.url||!this.pid)await this.use(p.url??s.app);else{await this.h.ask('go',{url:p.url});this.page.url=p.url;}
    await this.see();this.allowed(true);return `opened ${this.page.url}`;
  }
  async menu(){throw fail('NOT_SUPPORTED','a web page has no menu bar; click the menu in the page');}
  async press(i){
    if(i.kind==='image'&&i.name==='drawn area'||i.kind==='page')return this.mouse(i,'click');
    if(i.kind==='field'){await this.h.ask('hold',{...on(i),end:true});return 'background';}
    return this.sure(await this.h.ask('press',on(i)));
  }
  sure(r){return r.sure===false&&!r.dialog?'pressed, and the page went on to something else at that moment':'background';}
  async mouse(i,kind,more={}){return this.h.ask('mouse',{...on(i),kind,...more}).then(()=>'mouse');}
  async double(i){await this.h.ask('press',{...on(i),action:'double'});return 'background';}
  async context(i){await this.h.ask('press',{...on(i),action:'menu'});return 'background';}
  async drag(i,b){
    const from=await this.h.ask('place',on(i));if(from.draggable){await this.h.ask('drop',{...on(i),to:b.ref});return 'background';}
    const to=await this.h.ask('place',{ref:b.ref}),again=await this.h.ask('place',on(i));await this.h.ask('mouse',{kind:'drag',x:again.x,y:again.y,x2:to.x,y2:to.y});return 'mouse';
  }
  async hover(i){await this.mouse(i,'move');return 'background';}
  async scroll(s,o){
    if(s.on&&!/^(up|down|top|bottom)$/i.test(s.on)){const i=await this.find(s.on,{...o,verb:'wait'});if(!i)return null;await this.h.ask('press',{ref:i.ref,action:'show'});return `in view: ${line(i)}`;}
    const w=(s.on??'down').toLowerCase(),r=await this.h.ask('scroll',/^(top|bottom)$/.test(w)?{to:w}:{dy:w==='up'?-1:1});await this.change(150,40);return r.moved?`at ${r.at} of ${r.of}`:'nothing left to scroll';
  }
  async text(i){this.secret(i);const r=await this.h.ask('read',on(i));return (r.text||i.name)+(r.length>20000?`\n… ${r.length} characters in all`:'');}
  /** The browser types it, as a person would. For editors that keep their text in their own way. */
  async typed(i,text,end){const h=await this.h.ask('hold',{...on(i),end});if(!h.held)throw fail('NOT_FOCUSED',`"${i.name}" did not take the keyboard, so nothing was typed`);if(text===''&&!end)await this.h.ask('key',{key:'backspace'});else await this.h.ask('text',{text,soft:!!i.area});return this.h.ask('read',on(i));}
  async add(i,s){
    this.secret(i);const add=String(s.to);let r=await this.h.ask('set',{...on(i),value:add,end:true});if(r.rich)r={now:(await this.typed(i,add,true)).text};
    return i.secret||String(r.now??'').includes(add)?'background':`now ${q(String(r.now??'').slice(-160))}`;
  }
  async setValue(i,to,s){
    this.secret(i);const want=typeof to==='boolean'||typeof to==='number'?to:String(to),text=String(want);
    this.form=i.form;if(i.kind==='checkbox'||i.kind==='radio'){const yes=want===true||i.member||/^(true|on|yes|1)$/i.test(text);if(yes)await this.guard(i.name,i.kind,s,i);const r=await this.h.ask('check',{...on(i),want:yes});return r.already?'already so':`now ${yes?'on':'off'}`;}
    if(i.kind==='slider'||i.kind==='stepper'){const r=await this.h.ask('slide',{...on(i),value:text});return 'now '+r.now;}
    if(i.kind==='choice'){
      const {options}=await this.h.ask('options',on(i));if(!options)return this.list(i,text,s);
      const can=options.filter(o=>!o.off).map(o=>({...o,kind:'menu item'})),hit=[can.find(o=>plain(o.name)===plain(text)),can.find(o=>o.value===text),...match(can,{name:plain(text),label:text})].filter(Boolean)[0];
      if(!hit)throw fail('NOT_FOUND',`the list has no "${text}"; it has: ${options.map(o=>o.name).filter(Boolean).slice(0,30).join(' | ')}`);
      const r=await this.h.ask('choose',{...on(i),k:hit.k,name:hit.name});return r.already?'already so':`now ${r.now}`;
    }
    const had=i.ac?new Set(this.items.map(x=>x.ref)):null;let r=await this.h.ask('set',{...on(i),value:text});
    if(r.file){const files=text.split('\n').map(f=>f.trim().replace(/^~(?=\/)/,process.env.HOME??'~')).filter(Boolean),miss=files.find(f=>!fs.existsSync(f));if(miss)throw fail('NOT_FOUND',`there is no file ${miss}`);await this.h.ask('file',{...on(i),files});return `= ${files.map(f=>path.basename(f)).join(', ')}`;}
    const norm=t=>String(t??'').replace(/\r\n?/g,'\n').replace(/\u00A0/g,' ').trimEnd(),same=t=>norm(t)===norm(text);
    if(r.rich||!same(r.now)&&letters(r.now)!==letters(text))r={now:(await this.typed(i,text)).text};
    if(!i.secret&&!same(r.now)&&letters(r.now)!==letters(text)){for(const end=Date.now()+this.left(300);Date.now()<end&&!same(r.now);){await sleep(20);r={now:(await this.h.ask('read',on(i))).text};}if(!same(r.now)&&letters(r.now)!==letters(text))throw fail('NOT_ACCEPTED',`the field shows ${q(String(r.now))} instead`);}
    if(i.ac&&text)return this.suggested(i,text,had);
    return `= ${i.secret?'(hidden)':q(same(r.now)?text:String(r.now))}`;
  }
  /** A field with suggestions counts only once one of them is chosen. If one is exactly the text, take it; otherwise say what there is. */
  async suggested(i,text,had){
    const start=Date.now(),w=plain(text);let offer=[];
    for(let quiet=start;Date.now()-start<this.left(2500);){
      const items=await this.see();offer=items.filter(x=>!x.off&&x.name&&x.ref!==i.ref&&(x.kind==='menu item'||!had.has(x.ref)&&/^(button|link|row)$/.test(x.kind)&&plain(x.name).includes(w)));const hit=offer.filter(x=>plain(x.name)===w||plain(x.name).split(' | ').includes(w));
      if(hit.length)try{await this.h.ask('press',{ref:hit[0].ref});await this.h.ask('settle',{since:this.seq});return `= ${q(hit[0].name)}, chosen from the list`;}catch(e){if(e.code!=='STALE_REF')throw e;continue;}
      if(offer.length&&Date.now()-quiet>350)break;if(!offer.length&&Date.now()-start>700&&Date.now()-quiet>450)break;
      if(await this.change(120))quiet=Date.now();
    }
    return `= ${q(text)}${offer.length?`; the list offers: ${offer.slice(0,8).map(x=>x.name).join(' | ')}`:''}`;
  }
  /** Lists that a page draws by itself: open, choose, and close again if the choice is not in it. */
  async list(i,text,s){
    if(plain(i.value)===plain(text))return 'already so';
    const had=new Set(this.items.filter(x=>x.kind==='menu item').map(x=>x.ref));await this.h.ask('press',on(i));let count=0,steady=Date.now(),offer=[];
    for(const end=Date.now()+this.left(3000);;){
      offer=(await this.see()).filter(x=>x.kind==='menu item'&&!had.has(x.ref)&&!x.off);const hit=match(offer,{name:plain(text),label:text});
      if(hit.length)try{await this.guard(hit[0].name,'menu item',s,hit[0]);await this.h.ask('press',{ref:hit[0].ref});await this.h.ask('settle',{since:this.seq});return `now ${hit[0].name}`;}catch(e){if(e.code!=='STALE_REF')throw e;continue;}
      if(offer.length!==count){count=offer.length;steady=Date.now();}
      if(Date.now()>=end||count&&Date.now()-steady>400){await this.h.ask('key',{key:'escape'});throw fail('NOT_FOUND',`the list has no "${text}"; it has: ${offer.map(x=>x.name).slice(0,30).join(' | ')||'nothing readable'}`);}
      await this.change(120);
    }
  }
  async key(s){
    const {key,mods}=parseKey(s.on);this.allowed(true);const f=await this.h.ask('focused');if(f.dialog&&/^(return|enter|esc|escape)$/.test(key)){await this.h.ask('press',{ref:/^e/.test(key)&&key!=='enter'?900002:900001});return 'answered the dialog';}
    await this.bare(s,key,mods,f);await this.h.ask('key',{key,mods});return f.name?`in ${one(f.name).slice(0,60)}`:'pressed';
  }
  async surprise(){const n=this.answered?.length??0;const r=await super.surprise();if(r&&(this.answered?.length??0)>n)await this.h.ask('settle',{since:this.seq}).catch(()=>{});return r;}
}
/** Out of view come only things to use and headings, so that a long page stays short. */
export const viewOf=(items,all)=>{const a=items.filter(i=>!i.out),b=items.filter(i=>i.out&&(all||ACTIVE.has(i.kind)&&i.name||i.kind==='heading'||i.kind==='row'||i.kind==='table'));return {view:a,more:b};};
