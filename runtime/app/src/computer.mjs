/**
 * Computer use for every agent: read an app as short text, and run many steps in one call.
 *
 * A usual agent spends one model turn on each look and one on each click. Here a step names its target ("button Save") and the engine finds
 * it, waits for it, acts, checks the effect and goes on, without a model turn in between. The agent gets back what changed.
 * The native helper (native/hands.swift) holds the rules that must not be bypassed; this file holds the plan, the matching and the words.
 */
import crypto from 'node:crypto';import fs from 'node:fs';import net from 'node:net';import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';import {setTimeout as sleep} from 'node:timers/promises';

const fail=(code,message,extra={})=>Object.assign(new Error(message),{code,dispatched:false,...extra});
const SOURCE=fileURLToPath(new URL('../native/hands.swift',import.meta.url)),HOST=fileURLToPath(new URL('./computer-host.mjs',import.meta.url));
export const LABEL='io.navish.commander.computer';

// ---------------------------------------------------------------- the helper
const sourceId=()=>crypto.createHash('sha256').update(fs.readFileSync(SOURCE)).digest('hex').slice(0,12);
export function helperPaths(P){
  const id=sourceId(),dir=path.join(P.dataRoot,'computer');
  return {id,dir,binary:path.join(dir,'hands-'+id),socket:process.env.NAVISH_COMPUTER_SOCKET||path.join(P.stateRoot,'computer.sock'),
    policy:path.join(P.configRoot,'computer.json'),flows:path.join(P.configRoot,'computer-flows')};
}
/** Compile once per version of the source. Takes some ten seconds and needs Apple's command line tools. */
export function buildHelper(P){
  const h=helperPaths(P);if(fs.existsSync(h.binary))return h.binary;
  fs.mkdirSync(h.dir,{recursive:true,mode:0o700});const temp=h.binary+'.new-'+process.pid;
  const r=spawnSync('/usr/bin/nice',['-n','10','/usr/bin/swiftc','-O','-swift-version','5',SOURCE,'-o',temp],{encoding:'utf8',timeout:180000});
  if(r.status!==0){fs.rmSync(temp,{force:true});throw fail('HELPER_NOT_BUILT','The Mac helper could not be compiled: '+String(r.stderr||r.error?.message).slice(-600));}
  fs.renameSync(temp,h.binary);return h.binary;
}
const dial=socket=>new Promise((ok,no)=>{const s=net.connect(socket);s.once('connect',()=>{s.off('error',no);ok(s);});s.once('error',no);});
async function connect(P){
  const h=helperPaths(P);
  try{return await dial(h.socket);}catch{/* not running yet */}
  if(process.env.NAVISH_COMPUTER_SOCKET)throw fail('HELPER_NOT_RUNNING','The helper does not run at '+h.socket);
  if(process.platform!=='darwin')throw fail('NOT_A_MAC','Computer use works on macOS');
  buildHelper(P);
  // macOS gives screen and control rights to the program that started the helper. One LaunchAgent for all agents means one permission.
  const domain='gui/'+process.getuid(),kick=spawnSync('/bin/launchctl',['kickstart',domain+'/'+LABEL],{encoding:'utf8'});
  if(kick.status!==0){const c=spawn(process.execPath,[HOST],{detached:true,stdio:'ignore'});c.on('error',()=>{});c.unref();}
  for(const end=Date.now()+8000;Date.now()<end;){try{return await dial(h.socket);}catch{await sleep(40);}}
  throw fail('HELPER_NOT_RUNNING','The Mac helper did not start');
}
/** Everything a Mac needs for computer use: the compiled helper and the LaunchAgent that starts it on demand. Runs at each update. */
export function installHelper(P,{node=process.execPath,host=HOST,agents,run=spawnSync}={}){
  const binary=buildHelper(P),file=path.join(agents,LABEL+'.plist'),domain='gui/'+process.getuid(),x=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;');
  fs.writeFileSync(file,`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${LABEL}</string><key>ProgramArguments</key><array><string>${x(node)}</string><string>${x(host)}</string></array><key>ProcessType</key><string>Interactive</string><key>EnvironmentVariables</key><dict><key>HOME</key><string>${x(P.home)}</string></dict></dict></plist>`,{mode:0o600});
  run('/bin/launchctl',['bootout',domain+'/'+LABEL]);run('/bin/launchctl',['bootstrap',domain,file]);return {binary,file};
}
class Hands{
  static async open(P){const h=new Hands();h.s=await connect(P);h.n=0;h.wait=new Map();let rest='';
    h.s.setEncoding('utf8');h.s.on('data',d=>{rest+=d;let i;while((i=rest.indexOf('\n'))>=0){const m=JSON.parse(rest.slice(0,i));rest=rest.slice(i+1);const w=h.wait.get(m.id);h.wait.delete(m.id);w?.(m);}});
    const gone=()=>{for(const w of h.wait.values())w({ok:false,code:'HELPER_GONE',error:'the Mac helper stopped'});h.wait.clear();};h.s.on('close',gone);h.s.on('error',gone);return h;}
  async ask(op,args={}){
    const id=++this.n,m=await new Promise(ok=>{this.wait.set(id,ok);if(this.s.destroyed||!this.s.write(JSON.stringify({...args,op,id})+'\n')&&this.s.destroyed)ok({ok:false,code:'HELPER_GONE',error:'the Mac helper stopped'});});
    if(!m.ok)throw fail(m.code??'FAILED',m.error||m.code||'failed');return m;
  }
  close(){this.s.end();this.s.destroy();}
}

// ---------------------------------------------------------------- from an accessibility tree to a few lines
const KIND={AXButton:'button',AXCheckBox:'checkbox',AXRadioButton:'radio',AXTextField:'field',AXTextArea:'field',AXComboBox:'field',AXPopUpButton:'choice',AXMenuButton:'menu button',AXLink:'link',
  AXStaticText:'text',AXHeading:'heading',AXImage:'image',AXSlider:'slider',AXIncrementor:'stepper',AXMenuItem:'menu item',AXDisclosureTriangle:'toggle',AXRow:'row',AXOutlineRow:'row',AXSheet:'dialog',AXDialog:'dialog',
  AXWebArea:'page',AXTabGroup:'tabs',AXToolbar:'toolbar',AXPopover:'popover',AXDateField:'field',AXColorWell:'color',AXProgressIndicator:'progress'};
const SUBKIND={AXTabButton:'tab',AXSwitch:'checkbox',AXToggle:'checkbox',AXDialog:'dialog',AXSystemDialog:'dialog',AXSearchField:'field',AXApplicationAlertDialog:'dialog',AXApplicationDialog:'dialog',AXApplicationAlert:'dialog'};
const IGNORE=new Set(['AXCloseButton','AXFullScreenButton','AXMinimizeButton','AXZoomButton','AXIncrementArrow','AXDecrementArrow','AXIncrementPage','AXDecrementPage']);
const ACTIVE=new Set(['button','checkbox','radio','field','choice','menu button','link','slider','stepper','menu item','toggle','tab','color']);
const BOX=new Set(['dialog','page','tabs','toolbar','popover']);
export const plain=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/[“”„«»"]/g,'').replace(/[‘’]/g,"'").replace(/\s+/g,' ').replace(/(…|\.\.\.|:|\*)+$/,'').trim();
const one=s=>String(s??'').replace(/[\uE000-\uF8FF\u200B-\u200F\u2060\uFEFF\uFFFC]/g,'').replace(/\s+/g,' ').trim();   // without icon fonts and invisible marks

/** The useful part of a tree, in reading order. Each item keeps the number that the helper gave to its element. */
export function digest(tree){
  const nodes=tree.nodes??[],by=new Map(nodes.map(n=>[n.i,{...n,kids:[]}])),roots=[];
  for(const n of by.values()){const p=by.get(n.p);p?p.kids.push(n):roots.push(n);}
  const texts=n=>{const t=n.r==='AXStaticText'?one(n.v||n.n||n.d):n.r==='AXHeading'?one(n.n||n.d):n.r==='AXTextField'&&n.v?one(n.v):'';const below=n.kids.flatMap(texts);return t&&!below.includes(t)?[t,...below]:below;};
  const items=[];
  const visit=(n,depth,scope)=>{
    const kind=SUBKIND[n.s]??KIND[n.r];
    if(IGNORE.has(n.s)||n.r==='AXScrollBar')return;
    let own=one(n.n)||one(n.d)||one(n.l);
    const add=(name,extra={})=>{const it={ref:n.i,kind,name,depth,scope,f:n.f,off:n.off,focused:n.fo,selected:n.se,...extra};items.push(it);return it;};
    if(kind==='text'||kind==='heading'){const t=(kind==='heading'?'':one(n.v))||own||n.kids.flatMap(texts).join(' ')||one(n.v);if(t)add(t);for(const k of n.kids)if(KIND[k.r]==='link')visit(k,depth,scope);return;}
    if(kind==='row'){const cells=[...new Set(texts(n))].filter(Boolean);const it=add(cells.join(' | ')||own);for(const k of n.kids)below(k,depth+1,[...scope,it]);return;}
    if(kind==='field'){add(one(n.l)||own||one(n.ph)||one(n.h)||(n.r==='AXTextArea'?'text':''),{value:n.v??'',ph:n.ph,secret:n.s==='AXSecureTextField',long:n.len});return;}
    if(kind==='choice'||kind==='menu button'){add(own||one(n.h),{value:one(n.v)||texts(n)[0]||''});if(n.kids.length>1||n.kids[0]?.kids.length>1)for(const k of n.kids)visit(k,depth+1,scope);return;}
    if(kind==='checkbox'||kind==='radio'){add(own||texts(n).join(' ')||one(n.h),{on:n.v==='1'||n.v==='true',mixed:n.v==='2'});return;}
    if(ACTIVE.has(kind)){const it=add(own||one(typeof n.v==='string'&&!/^[\d.]+$/.test(n.v)?n.v:'')||texts(n).join(' ')||one(n.h),kind==='slider'||kind==='stepper'?{value:n.v}:{open:n.ex});
      for(const k of n.kids)if(ACTIVE.has(SUBKIND[k.s]??KIND[k.r])||k.r==='AXMenu')visit(k,depth+1,scope);if(!it.name&&!it.off)it.name=n.kids.map(k=>one(k.d||k.n)).find(Boolean)??'';return;}
    if(kind==='image'){if(own)add(own);}
    else if(BOX.has(kind)){const it=add(own||(kind==='dialog'?texts(n)[0]??'':''),kind==='page'?{url:n.u}:{});for(const k of n.kids)visit(k,depth+1,[...scope,it]);return;}
    for(const k of n.kids)visit(k,depth,scope);
  };
  // Inside a row the text is already in the row's own line; only what can be used stays.
  const below=(n,depth,scope)=>{const k=SUBKIND[n.s]??KIND[n.r];if(ACTIVE.has(k)&&k!=='link'||k==='link')visit(n,depth,scope);else for(const c of n.kids)below(c,depth,scope);};
  for(const r of roots)visit(r,0,[]);
  // A field without a name of its own is called by the label at its left or above it.
  const labels=items.filter(i=>i.kind==='text'&&i.f&&i.name.length<60),used=new Set();
  for(const it of items)if((it.kind==='field'||it.kind==='choice'||it.kind==='slider')&&!it.name&&it.f){
    const [x,y,w,h]=it.f;let best=null,near=1e9;
    for(const l of labels){const [a,b,c,d]=l.f;const left=a+c<=x+8&&b<y+h&&b+d>y?x-(a+c):1e9,above=b+d<=y+6&&a<x+w&&a+c>x&&Math.abs(a-x)<60?(y-(b+d))*2+20:1e9,q=Math.min(left<240?left:1e9,above<90?above:1e9);if(q<near){near=q;best=l;}}
    if(best){it.name=best.name.replace(/[:*]\s*$/,'');used.add(best);}
  }
  // On web pages the label is a text of its own next to the control. One of the two is enough.
  const named=new Set(items.filter(i=>ACTIVE.has(i.kind)).map(i=>plain(i.name))),title=plain(nodes.find(n=>n.r==='AXWindow')?.n);
  for(const l of labels)if(named.has(plain(l.name))||title&&plain(l.name)===title&&!l.scope.length)used.add(l);
  return items.filter(i=>!used.has(i)&&(i.name||i.value||ACTIVE.has(i.kind)&&i.kind!=='button'||i.kind==='page'||i.kind==='dialog'));
}
const q=s=>JSON.stringify(s.length>160?s.slice(0,157)+'…':s);
export function line(i){
  const state=[i.off&&'disabled',i.focused&&i.kind==='field'&&'focused',i.selected&&i.kind!=='text'&&'selected',i.open===true&&i.kind==='toggle'&&'open'].filter(Boolean).join(', ');
  const body=i.kind==='text'?q(i.name):i.kind==='field'?`field ${i.name} = ${i.secret?'(password, left to the owner)':q(String(i.value))}${i.long?` (${i.long} characters)`:''}`:i.kind==='choice'?`choice ${i.name} = ${q(i.value)}`
    :i.kind==='checkbox'||i.kind==='radio'?`${i.kind} ${i.name} [${i.mixed?'mixed':i.on?'on':'off'}]`:i.kind==='slider'||i.kind==='stepper'?`${i.kind} ${i.name} = ${i.value}`:i.kind==='page'?`page ${q(i.name)}${i.url&&i.url!=='about:blank'?' '+i.url:''}`:`${i.kind} ${i.kind==='row'||i.kind==='dialog'?q(i.name):i.name}`.trim();
  return `${i.pixel?'':`#${i.ref} `}${body}${state?` (${state})`:''}`;
}
export function render(items,{find,max=7000}={}){
  let list=items,out=[],size=0,left=0;
  if(find){const w=plain(find);list=items.filter(i=>plain(`${i.kind} ${i.name} ${i.value??''}`).includes(w));}
  for(const i of list){const l='  '.repeat(Math.min(i.depth,4))+line(i);if(size+l.length>max){left++;continue;}out.push(l);size+=l.length+1;}
  if(left)out.push(`… ${left} more. Narrow it with find, or name the target in a step; steps search everything.`);
  return out.join('\n');
}
/** Only what is new, different or gone. The whole screen if most of it changed. */
export function difference(before,after){
  const row=i=>line({...i,focused:false}),key=i=>`${i.ref}`,a=new Map(before.map(i=>[key(i),row(i)])),b=new Map(after.map(i=>[key(i),row(i)])),was=new Set(before.map(i=>row(i).replace(/^#\d+ /,'')));
  const add=[],change=[],gone=[];
  for(const [k,l] of b){if(!a.has(k)){if(!was.has(l.replace(/^#\d+ /,'')))add.push('+ '+l);}else if(a.get(k)!==l)change.push('~ '+l);}
  const is=new Set([...b.values()].map(l=>l.replace(/^#\d+ /,'')));for(const [k,l] of a)if(!b.has(k)&&!is.has(l.replace(/^#\d+ /,'')))gone.push('- '+l);
  if(add.length>Math.max(25,after.length*0.6))return null;
  return [...change,...add,...(gone.length>12?[`- ${gone.length} items gone`]:gone)];
}

// ---------------------------------------------------------------- finding what a step means
const WORDS=['menu button','menu item','button','checkbox','radio','field','choice','link','text','heading','image','slider','stepper','toggle','tab','row','dialog','color'];
export function parseTarget(t){
  const s=one(t),n=/^#(\d+)$/.exec(s);if(n)return {ref:Number(n[1]),label:s};
  const w=WORDS.find(k=>s.toLowerCase().startsWith(k+' '));
  return {kind:w,name:plain(w?s.slice(w.length+1):s),whole:plain(s),label:s};
}
/** All items that fit best. More than one means that the agent has to say which one; the engine never guesses. */
export function match(items,target,{verb='click',within}={}){
  const t=typeof target==='string'?parseTarget(target):target;
  if(t.ref)return items.filter(i=>i.ref===t.ref);
  let pool=items;
  if(within){const boxes=match(items.filter(i=>i.kind==='row'||BOX.has(i.kind)),within);pool=items.filter(i=>i.scope.some(s=>boxes.includes(s)));}
  else{const dialogs=items.filter(i=>i.kind==='dialog');if(dialogs.length){const top=dialogs.at(-1),inside=items.filter(i=>i.scope.includes(top)||i===top||i.kind==='menu item');if(inside.length>1)pool=inside;}}
  const fits=i=>verb==='set'?['field','choice','checkbox','radio','slider','stepper'].includes(i.kind):verb==='type'?i.kind==='field':true;
  const score=(i,name,kind)=>{
    if(!name||!fits(i)||kind&&i.kind!==kind)return 0;
    const n=plain(i.name),ph=plain(i.ph),v=i.kind==='choice'?plain(i.value):'';let s=0;
    for(const x of [n,ph,v]){if(!x)continue;s=Math.max(s,x===name?100:x.split(' | ').includes(name)?96:x.startsWith(name+' ')?80:x.startsWith(name)?72:new RegExp(`(^|[^\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}($|[^\\p{L}\\p{N}])`,'u').test(x)?60:name.length>3&&x.includes(name)?50:0);}
    return s?s+(verb==='wait'||verb==='read'?0:ACTIVE.has(i.kind)?8:i.kind==='row'?6:i.kind==='text'?0:2):0;
  };
  for(const [name,kind] of t.kind?[[t.name,t.kind],[t.whole,null]]:[[t.name,null]]){
    const ranked=pool.map(i=>[score(i,name,kind),i]).filter(x=>x[0]>0),top=Math.max(0,...ranked.map(x=>x[0]));
    if(top)return ranked.filter(x=>x[0]===top).map(x=>x[1]);
  }
  return [];
}
/** Buttons whose effect reaches other people, costs money, destroys something or gives a right. They need the owner's word. */
const RISKY=/^(send|submit|post|publish|tweet|reply all|delete|remove|erase|trash|move to (trash|bin)|empty|discard|don'?t save|overwrite|replace|pay|buy|order( now)?$|place order|purchase|check ?out|subscribe|transfer|donate|sign (?!in\b|out\b)|accept|agree|authori[sz]e|allow|grant|approve|confirm|uninstall|reset|shut ?down|restart|invite|share|merge|deploy|book now|senden|absenden|abschicken|löschen|entfernen|verwerfen|nicht sichern|ersetzen|bezahlen|zahlen|kaufen|jetzt kaufen|bestellen|überweisen|veröffentlichen|posten|akzeptieren|zustimmen|erlauben|genehmigen|bestätigen|unterschreiben|zurücksetzen|einladen|teilen|buchen)(\b|$|(?=\s))/u;
export const risky=(name,kind='button')=>['button','link','menu item','image','text','menu button'].includes(kind)&&RISKY.test(plain(name));

// ---------------------------------------------------------------- doing
const KEYS={command:'cmd',control:'ctrl',option:'alt',opt:'alt',strg:'ctrl','⌘':'cmd','⇧':'shift','⌥':'alt','⌃':'ctrl'};
export function parseKey(k){const parts=String(k).toLowerCase().split('+').map(s=>s.trim()).filter(Boolean),key=String(k).trim().endsWith('++')?'+':parts.pop();return {key,mods:parts.map(m=>KEYS[m]??m)};}
const SETTLE=70;
class Run{
  constructor(h,deadline){this.h=h;this.deadline=deadline;this.items=[];this.front=null;}
  left(max=1e9){return Math.max(0,Math.min(max,this.deadline-Date.now()));}
  async use(name,{write=true}={}){
    const {apps}=await this.h.ask('apps');const w=plain(name);
    const pid=typeof name==='number'?name:Number(/^pid (\d+)$/.exec(w)?.[1]);
    const fits=pid?apps.filter(x=>x.pid===pid):[x=>plain(x.name)===w||x.bundle.toLowerCase()===w,x=>plain(x.name).startsWith(w),x=>plain(x.name).includes(w)].map(f=>apps.filter(f)).find(l=>l.length)??[];
    // Two copies of one app, for example a second Chrome with another profile: the agent has to say which.
    if(fits.length>1)throw fail('AMBIGUOUS',`${fits.length} running apps fit "${name}". Use one of: ${fits.map(x=>`"pid ${x.pid}" (${x.name}${x.front?', in front':''})`).join(', ')}`);
    const a=fits[0];if(!a)return false;
    if(write){await this.h.ask('end');await this.h.ask('begin',{pid:a.pid,timeoutMs:Math.min(6000,this.left())});}
    this.pid=a.pid;this.app=a;this.woke=false;this.waited=undefined;return true;
  }
  async see({all=false}={}){
    const t=await this.h.ask('tree',{pid:this.pid,window:this.window,...(all?{visible:false,limit:8000,budgetMs:Math.min(4000,this.left())}:{budgetMs:2500})});
    this.seq=t.seq;this.windows=t.windows;this.cut=t.truncated;const items=digest(t);if(!all)this.items=items;
    // Chrome and Electron build their readable page only when somebody asks. The first look has to give them that moment.
    if(t.waking&&!this.woke){const page=items.find(i=>i.kind==='page');if((!page||!items.some(i=>i.scope.includes(page)))&&(this.waited??=Date.now())+3000>Date.now()&&this.left()){await sleep(120);return this.see({all});}this.woke=true;}
    return items;
  }
  /** Programs that draw their own surface have no readable tree. Their text is read from the pixels, on this Mac. */
  async seePixels(){const {texts}=await this.h.ask('ocr',{pid:this.pid,window:this.window,fast:true});return texts.map((t,k)=>({ref:`t${k+1}`,kind:'text',name:one(t.t),depth:0,scope:[],f:t.f,pixel:true}));}
  async change(ms){const r=await this.h.ask('wait',{pid:this.pid,since:this.seq,quietMs:SETTLE,timeoutMs:Math.max(1,Math.min(ms,this.left()))});return r.changed;}
  /** Look, and look again at each change, until the target is there and can be used. */
  async find(target,{verb='click',within,timeout=5000,optional=false}={}){
    // Text that is being waited for will appear by itself; searching out of sight and in the picture is slow and comes later.
    const start=Date.now(),end=start+Math.min(timeout,this.left()),patience=this.drawn&&!within?0:verb==='wait'?2500:verb==='read'?600:250;let looked=false,found=[],picture=start+patience,t=parseTarget(target);
    for(let round=0;;round++){
      found=match(await this.see(),t,{verb,within});
      if(found.length>1&&verb!=='click'&&verb!=='set'&&verb!=='type')return found[0];
      if(found.length===1&&(!found[0].off||verb==='wait'||verb==='read'))return found[0];
      if(found.length>1){const live=found.filter(i=>!i.off);if(live.length===1)return live[0];
        // The same button twice at the same place is one button.
        if(live.length&&live.every(i=>i.f&&live[0].f&&Math.abs(i.f[0]-live[0].f[0])<4&&Math.abs(i.f[1]-live[0].f[1])<4))return live.find(i=>ACTIVE.has(i.kind))??live[0];
        if(live.length)throw fail('AMBIGUOUS',`${live.length} things fit "${target}". Use one of these numbers, or add in: ${live.slice(0,8).map(line).join('; ')}`);}
      if(!looked&&!found.length&&!optional&&Date.now()-start>=Math.min(patience,(end-start)/2)){                   // Perhaps it is there but scrolled out of sight.
        looked=true;
        // Drawn surfaces show text that no tree contains. Reading the picture is quicker than walking everything out of sight.
        if(!within&&verb!=='set'&&verb!=='type'){const px=match(await this.seePixels().catch(()=>[]),t,{verb:'wait'});if(px.length===1){this.drawn=true;return px[0];}}
        const far=match(await this.see({all:true}),t,{verb,within});
        if(far.length===1||far.length>1&&(verb==='wait'||verb==='read')){try{await this.h.ask('press',{ref:far[0].ref,action:'AXScrollToVisible'});await this.change(300);const now=match(await this.see(),t,{verb,within});return now[0]??far[0];}catch{return far[0];}}
      }
      if(verb==='wait'&&looked&&!within&&Date.now()>picture+900){picture=Date.now();const px=match(await this.seePixels().catch(()=>[]),t,{verb});if(px.length)return px[0];}
      const rest=Math.min(end-Date.now(),this.left());
      if(rest<=0){if(optional)return null;if(found.length)throw fail('DISABLED',`"${target}" is there but disabled`);throw fail('NOT_FOUND',`nothing on the screen fits "${target}"${/^\d+$/.test(target)?`. If this is a number from a look, write it as #${target}`:''}`);}
      await this.change(Math.min(rest,round?400:120));
    }
  }
  /** The real mouse and keyboard, and the front of the screen, belong to the owner. Wait for a quiet moment; give the front back afterwards. */
  async quiet(why){
    for(const end=Date.now()+this.left(6000);;){const {idle}=await this.h.ask('idle');if(idle>=1.3)return;if(Date.now()>=end)throw fail('USER_ACTIVE',`${why} needs a moment without the owner's keyboard and mouse. Try again when they pause`);await sleep(120);}
  }
  async toFront(why){
    const {front}=await this.h.ask('idle');if(front===this.pid)return this.quiet(why);
    await this.quiet(why);this.front??=front;const r=await this.h.ask('activate',{pid:this.pid});if(!r.front)throw fail('NOT_IN_FRONT','macOS did not bring the app to the front');await sleep(60);
  }
  async giveBack(){if(this.front&&this.front!==this.pid)try{const {front,idle}=await this.h.ask('idle');if(front===this.pid&&idle>0.5)await this.h.ask('activate',{pid:this.front,restore:true});}catch{/* the owner moved on */}this.front=null;}
  async mouse(i,kind,more={}){if(!i.f)throw fail('NO_PLACE',`"${i.name}" has no place on the screen`);await this.toFront('Using the mouse');
    if(!i.pixel){const now=(await this.see()).find(x=>x.ref===i.ref);if(now?.f)i=now;}
    await this.h.ask('mouse',{pid:this.pid,kind,x:i.f[0]+i.f[2]/2,y:i.f[1]+i.f[3]/2,...more});return 'mouse';}
  async press(i){
    if(i.pixel||i.kind==='image')return this.mouse(i,'click');
    if(i.kind==='choice'||i.kind==='menu button')await this.quiet('Opening a list');
    try{
      if(i.kind==='row'&&i.scope.some(s=>s.kind==='page'))try{        // In web-based apps a row is pressed like a button. If nothing moves, the mouse does it.
        const seq=(await this.h.ask('wait',{pid:this.pid,since:1e9,timeoutMs:1})).seq;await this.h.ask('press',{ref:i.ref});
        if((await this.h.ask('wait',{pid:this.pid,since:seq,quietMs:30,timeoutMs:500})).changed)return 'background';return this.mouse(i,'click');
      }catch(e){if(e.code!=='NOT_SUPPORTED')throw e;return this.mouse(i,'click');}
      if(i.kind==='row'){await this.h.ask('set',{ref:i.ref,attr:'AXSelected',value:true});return 'background';}
      if(i.kind==='field'){await this.h.ask('focus',{ref:i.ref});return 'background';}
      await this.h.ask('press',{ref:i.ref});return 'background';
    }catch(e){if(e.code!=='NOT_SUPPORTED')throw e;return this.mouse(i,'click');}
  }
  guard(name,kind,s){if(risky(name,kind)&&!s.approved)throw fail('NEEDS_APPROVAL',`"${one(name)}" can reach other people, cost money, delete something or grant a right. Ask the owner about exactly this. After a yes, send this step again with approved: true`,{what:one(name)});}
  async setValue(i,to,s){
    const want=typeof to==='boolean'||typeof to==='number'?to:String(to);
    if(i.kind==='checkbox'||i.kind==='radio'){const on=want===true||/^(true|on|yes|1)$/i.test(String(want));if(i.on===on&&!i.mixed)return 'already so';await this.h.ask('press',{ref:i.ref});return `now ${on?'on':'off'}`;}
    if(i.kind==='slider'||i.kind==='stepper'){const r=await this.h.ask('set',{ref:i.ref,value:Number(want)});return 'now '+r.now;}
    if(i.kind==='choice'){
      if(plain(i.value)===plain(want))return 'already so';
      await this.quiet('Opening a list');await this.h.ask('press',{ref:i.ref});
      // An open list holds the owner's keyboard. If the choice is not in it, close it as soon as the list is complete.
      let count=0,steady=0;for(let end=Date.now()+this.left(2500);;){
        const open=await this.h.ask('openMenu',{pid:this.pid}),t=await this.h.ask('tree',{pid:this.pid,root:open.ref??i.ref}),menu=digest(t).filter(x=>x.kind==='menu item');this.seq=t.seq;const hit=match(menu,{name:plain(want),label:String(want)});
        if(hit.length){await this.h.ask('press',{ref:hit[0].ref});return `now ${hit[0].name}`;}
        if(menu.length!==count){count=menu.length;steady=Date.now();}
        if(Date.now()>=end||count&&Date.now()-steady>500){await this.h.ask('closeMenu',{pid:this.pid}).catch(()=>{});throw fail('NOT_FOUND',`the list has no "${want}"; it has: ${menu.map(x=>x.name).filter(Boolean).slice(0,30).join(' | ')||'nothing readable'}`);}
        await this.change(80);
      }
    }
    if(i.secret)throw fail('PASSWORD_FIELD','password fields are left to the owner');
    const same=t=>String(t??'').replace(/\r\n?/g,'\n')===want||String(t??'').length>=20000;
    // A web page in the background takes in a new value late. Waiting for it is far better than taking the owner's screen.
    const taken=async()=>{for(const end=Date.now()+this.left(i.scope.some(s=>s.kind==='page')?2500:300);;){if(same((await this.h.ask('read',{ref:i.ref})).text))return true;if(Date.now()>=end)return false;await sleep(30);}};
    if(i.scope.some(s=>s.kind==='page'))await this.h.ask('focus',{ref:i.ref}).catch(()=>{});       // Web fields ignore a value while they do not have the focus.
    try{const r=await this.h.ask('set',{ref:i.ref,value:want});if(same(r.now)||await taken())return `= ${q(want)}`;}catch(e){if(e.code!=='NOT_SUPPORTED')throw e;}
    // Some fields accept text only the way a person enters it.
    try{await this.h.ask('focus',{ref:i.ref});const r=await this.h.ask('insert',{ref:i.ref,text:want,all:true});if(same(r.now)||await taken())return `= ${q(want)}`;}catch(e){if(e.code!=='NOT_SUPPORTED')throw e;}
    await this.toFront('Typing');await this.h.ask('focus',{ref:i.ref});await this.h.ask('key',{pid:this.pid,key:'a',mods:['cmd']});await this.h.ask('text',{pid:this.pid,text:want});await sleep(80);
    const r=await this.h.ask('read',{ref:i.ref});if(!same(r.text))throw fail('NOT_ACCEPTED',`the field shows ${q(r.text)} instead`);return `= ${q(want)} (typed)`;
  }
  async key(s){
    const {key,mods}=parseKey(s.on);
    if(mods.includes('cmd')&&key.length===1){const code=(mods.includes('shift')?1:0)+(mods.includes('alt')?2:0)+(mods.includes('ctrl')?4:0);
      try{const d=await this.h.ask('shortcut',{pid:this.pid,mods:code,char:key,dry:true});this.guard(d.title,'menu item',s);const r=await this.h.ask('shortcut',{pid:this.pid,mods:code,char:key});return `menu item ${r.title}`;}catch(e){if(e.code!=='NOT_SUPPORTED')throw e;}}
    if(!mods.length&&(key==='return'||key==='enter'||key==='escape'||key==='esc')){
      const box=(await this.see()).filter(i=>i.kind==='dialog').at(-1);
      if(box){const b=await this.h.ask('link',{ref:box.ref,attr:key[0]==='e'&&key!=='enter'?'AXCancelButton':'AXDefaultButton'});if(b.ref){this.guard(b.name,'button',s);await this.h.ask('press',{ref:b.ref});return `button ${b.name}`;}}
      if(key==='return'||key==='enter'){const f=await this.h.ask('focused',{pid:this.pid});if(f.ref&&f.role==='AXTextField')try{await this.h.ask('press',{ref:f.ref,action:'AXConfirm'});return 'confirmed the field';}catch(e){if(e.code!=='NOT_SUPPORTED')throw e;}}
    }
    if(mods.includes('cmd')&&/^(return|enter|delete|backspace)$/.test(key)&&!s.approved)throw fail('NEEDS_APPROVAL',`${s.on} often sends or deletes. Ask the owner about exactly this. After a yes, send this step again with approved: true`,{what:s.on});
    await this.toFront('Pressing a key');await this.h.ask('key',{pid:this.pid,key,mods});return 'pressed';
  }
  async step(s){
    const o={within:s.in,timeout:s.timeout_ms??5000,optional:s.optional};
    if(s.do==='open'){
      if(!s.app&&!s.on)throw fail('BAD_STEP','open needs app, or on with a file or web address');
      if(s.app&&!s.on&&await this.use(s.app)&&(await this.see()).length)return `${this.app.name} is open`;
      const r=await this.h.ask('open',{app:s.app,target:s.on,front:false});for(let k=0;k<40&&!await this.use(r.pid);k++)await sleep(100);
      this.window=undefined;for(const end=Date.now()+this.left(8000);Date.now()<end;){if((await this.see()).length)break;await this.change(200);}return `opened ${s.on??this.app?.name}`;
    }
    if(!this.pid)throw fail('NO_APP','name the app, or begin with a step that opens one');
    if(s.do==='wait'){
      if(!s.on){await this.see();await this.change(s.timeout_ms??1000);return 'waited';}
      if(s.gone){for(const end=Date.now()+Math.min(o.timeout,this.left());;){if(!match(await this.see(),s.on,{verb:'wait',within:s.in}).length)return `"${s.on}" is gone`;if(Date.now()>=end)throw fail('STILL_THERE',`"${s.on}" is still there`);await this.change(Math.min(400,end-Date.now()));}}
      const i=await this.find(s.on,{...o,verb:'wait',timeout:s.timeout_ms??15000});return i?`there: ${line(i)}`:null;
    }
    if(s.do==='menu'){const p=String(s.on).split(/\s*(?:>|→|›)\s*/).filter(Boolean);this.guard(p.at(-1),'menu item',s);await this.h.ask('menu',{pid:this.pid,path:p});return 'background';}
    if(s.do==='key')return this.key(s);
    if(s.do==='scroll'){
      if(s.on&&!/^(up|down|top|bottom)$/i.test(s.on)){const i=await this.find(s.on,{...o,verb:'wait'});return i?`in view: ${line(i)}`:null;}
      const w=this.items.length?this.items:await this.see(),box=w.filter(i=>i.f).sort((a,b)=>b.f[2]*b.f[3]-a.f[2]*a.f[3])[0];const big=/top|bottom/i.test(s.on??'')?100000:600;return this.mouse(box,'scroll',{dy:/up|top/i.test(s.on??'')?-big:big});
    }
    if(!s.on)throw fail('BAD_STEP',`${s.do} needs on`);
    if(s.do==='set'){if(s.to===undefined)throw fail('BAD_STEP','set needs to');const i=await this.find(s.on,{...o,verb:'set'});return i?this.setValue(i,s.to,s):null;}
    if(s.do==='type'){const i=await this.find(s.on,{...o,verb:'type'});if(!i)return null;await this.h.ask('focus',{ref:i.ref});try{const before=String(i.value),r=await this.h.ask('insert',{ref:i.ref,text:String(s.to)});if(r.now!==before&&r.now.includes(String(s.to)))return 'background';}catch(e){if(e.code!=='NOT_SUPPORTED')throw e;}
      await this.toFront('Typing');await this.h.ask('text',{pid:this.pid,text:String(s.to)});return 'typed';}
    if(s.do==='read'){const i=await this.find(s.on,{...o,verb:'read'});if(!i)return null;if(i.pixel||i.kind==='row')return i.name;const r=await this.h.ask('read',{ref:i.ref});return (r.text||i.name)+(r.length>20000?`\n… ${r.length} characters in all`:'');}
    const i=await this.find(s.on,o);if(!i)return null;this.guard(i.name,i.kind,s);
    if(s.do==='click')return this.press(i);
    if(s.do==='double_click'){try{await this.h.ask('press',{ref:i.ref,action:'AXOpen'});return 'background';}catch(e){if(e.code!=='NOT_SUPPORTED')throw e;}return this.mouse(i,'double');}
    if(s.do==='right_click'){await this.quiet('Opening a menu');try{await this.h.ask('press',{ref:i.ref,action:'AXShowMenu'});return 'background';}catch(e){if(e.code!=='NOT_SUPPORTED')throw e;}return this.mouse(i,'right');}
    if(s.do==='drag'){const b=await this.find(String(s.to),{timeout:o.timeout,verb:'wait'});return this.mouse(i,'drag',{x2:b.f[0]+b.f[2]/2,y2:b.f[1]+b.f[3]/2});}
    throw fail('BAD_STEP',`unknown step ${s.do}`);
  }
}
const short=s=>[s.do,s.app&&q(s.app),s.on!==undefined&&q(String(s.on)),s.in&&'in '+q(s.in)].filter(Boolean).join(' ');
const fill=(v,vars)=>typeof v==='string'?v.replace(/\{\{\s*([\w-]+)\s*\}\}/g,(_,k)=>{if(vars?.[k]===undefined)throw fail('MISSING_VALUE',`this flow needs a value for ${k}`);return String(vars[k]);}):v;
const flowFile=(P,name)=>{if(!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name))throw fail('BAD_NAME','a flow name has small letters, digits and hyphens');return path.join(helperPaths(P).flows,name+'.json');};
export function listFlows(P){let dir=helperPaths(P).flows,out=[];try{for(const f of fs.readdirSync(dir).filter(f=>f.endsWith('.json')).sort())try{const d=JSON.parse(fs.readFileSync(path.join(dir,f)));out.push(`${f.slice(0,-5)}: ${d.steps.length} steps in ${d.app??'the opened app'}${d.vars?.length?', needs '+d.vars.join(', '):''}`);}catch{/* not a flow */}}catch{/* none yet */}return out;}

/** What an app shows. Without an app: which apps are open, and the saved flows. */
export async function look(args,P){
  const started=Date.now(),h=await Hands.open(P);
  try{
    const run=new Run(h,started+18000);
    if(!args.app){const {apps}=await h.ask('apps'),flows=listFlows(P);
      return {computer:true,head:{apps:apps.length,ms:Date.now()-started},text:apps.map(a=>`${a.name}${apps.filter(x=>x.name===a.name).length>1?` (pid ${a.pid})`:''}${a.front?' (in front)':''}${a.access==='look'?' (read only)':''}`).join('\n')+(flows.length?'\nSaved flows:\n'+flows.join('\n'):'')};}
    if(!await run.use(args.app,{write:false}))throw fail('APP_NOT_OPEN',`${args.app} is not open; a step {do:"open", app:"${args.app}"} opens it`);
    run.window=args.window;let items=await run.see({all:!!args.all});
    for(let k=0;k<8&&items.filter(i=>i.kind!=='page').length<2&&Date.now()-started<2500;k++){await run.change(250);items=await run.see({all:!!args.all});}
    let pixels=false;if(items.filter(i=>i.kind!=='page').length<3){const t=await run.seePixels().catch(()=>[]);if(t.length){pixels=true;items=[...items,...t];}}
    const out={computer:true,head:{app:run.app.name,...(run.windows.length?{window:run.windows[0].title,...(run.windows.length>1?{otherWindows:run.windows.slice(1,9).map(w=>w.title).filter(Boolean)}:{})}:{note:'no open window'}),...(run.app.access==='look'?{access:'read only'}:{}),...(pixels?{note:'read from the picture; clicks need the mouse'}:{}),...(run.cut?{cut:true}:{}),ms:0},text:render(items,{find:args.find,max:args.maxChars??7000})};
    if(args.picture){const s=await h.ask('shot',{pid:run.pid,window:args.window,maxWidth:1200});out.imageBlocks=[{mimeType:'image/jpeg',data:s.jpeg}];}
    out.head.ms=Date.now()-started;return out;
  }finally{h.close();}
}
/** Run steps. Stops at the first one that does not work and shows the screen at that moment, so that the agent can go on from there. */
export async function act(args,P){
  const started=Date.now();let {app,steps}=args,saved;
  if(args.flow){try{saved=JSON.parse(fs.readFileSync(flowFile(P,args.flow)));}catch(e){if(e.code==='BAD_NAME')throw e;throw fail('NO_SUCH_FLOW',`there is no flow ${args.flow}; saved are: ${listFlows(P).map(l=>l.split(':')[0]).join(', ')||'none'}`);}
    app??=saved.app;steps=[...saved.steps.map(s=>Object.fromEntries(Object.entries(s).map(([k,v])=>[k,fill(v,args.vars)]))),...(steps??[])];}
  if(!steps?.length)throw fail('BAD_REQUEST','steps or flow');
  if(args.save)flowFile(P,args.save);
  const h=await Hands.open(P),run=new Run(h,started+Math.min(args.timeout_ms??18000,20000)),done=[];let error=null,at=-1,before=[];
  try{
    run.window=args.window;
    if(app){if(!await run.use(app)){if(steps[0].do!=='open')steps=[{do:'open',app},...steps];}else before=await run.see();}
    else await h.ask('begin');
    for(const [k,s] of steps.entries()){
      if(run.left()<=0){error=fail('OUT_OF_TIME','the time for this call is over; send the remaining steps in a new call');at=k;break;}
      const t=Date.now();
      try{
        if(s.do==='wait')await run.giveBack();                             // Waiting needs nobody's screen.
        const r=await run.step(s);if(!before.length&&s.do==='open')before=run.items;
        done.push(`${k+1} ${r===null?'skipped, not there':'ok'} ${short(s)}${r&&r!=='background'?': '+r:''} ${Date.now()-t}ms`);
        if(s.do!=='wait'&&s.do!=='read'&&r!==null){const fast=s.do==='set'&&steps[k+1]?.do==='set';await run.change(k===steps.length-1?450:fast?50:160);}
      }catch(e){if(!e.code)throw e;error=e;at=k;break;}
    }
    if(error&&run.pid)await h.ask('closeMenu',{pid:run.pid}).catch(()=>{});
    await run.giveBack();
    let after=[],shown='';
    if(run.pid){
      // Let slow reactions of the app arrive before the answer: a dialog, a new text.
      if(!error&&steps.at(-1).do!=='wait')for(let k=0;k<3&&await run.change(120);k++)await run.see();
      after=await run.see().catch(()=>[]);const d=error?null:difference(before,after);
      shown=d===null?(error?'Screen now:\n':'New screen:\n')+render(after,{max:args.maxChars??5000}):d.length?'Changed:\n'+d.slice(0,60).join('\n')+(d.length>60?`\n… ${d.length-60} more`:''):'Nothing visible changed.';
    }
    if(!error&&args.save){const keep=steps.map(({approved,...s})=>s),vars=[...new Set(JSON.stringify(keep).match(/\{\{\s*[\w-]+\s*\}\}/g)?.map(v=>v.replace(/[{}\s]/g,''))??[])];
      fs.mkdirSync(path.dirname(flowFile(P,args.save)),{recursive:true,mode:0o700});fs.writeFileSync(flowFile(P,args.save),JSON.stringify({app,steps:keep,vars,savedAt:new Date().toISOString()},null,1),{mode:0o600});}
    const out={computer:true,head:{state:error?(error.code==='NEEDS_APPROVAL'?'needs_approval':'stopped'):'done',steps:`${done.length}/${steps.length}`,ms:0,...(error?{at:at+1,step:short(steps[at]),code:error.code,why:error.message}:{}),...(args.save&&!error?{saved:args.save}:{}),...(run.windows?.length?{window:run.windows[0].title}:{})},text:[...done,shown].filter(Boolean).join('\n')};
    out.head.ms=Date.now()-started;return out;
  }finally{h.close();}
}
