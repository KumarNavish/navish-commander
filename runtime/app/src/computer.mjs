/**
 * Computer use for every agent: read an app as short text, and run many steps in one call.
 *
 * A usual agent spends one model turn on each look and one on each click. Here a step names its target ("button Save") and the engine finds
 * it, waits for it, acts, checks the effect and goes on, without a model turn in between. The agent gets back what changed.
 * The native helper (native/hands.swift) holds the rules that must not be bypassed; this file holds the plan, the matching and the words.
 */
import crypto from 'node:crypto';import fs from 'node:fs';import net from 'node:net';import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';import {setTimeout as sleep} from 'node:timers/promises';
import {isChat,plain,risky,riskyKey} from './computer-risk.mjs';
import {allowed} from './files.mjs';import {follow,launch,records,runsDir} from './computer-runs.mjs';
export {plain,risky};

export const fail=(code,message,extra={})=>Object.assign(new Error(message),{code,dispatched:false,...extra});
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
export const dial=socket=>new Promise((ok,no)=>{const s=net.connect(socket);s.once('connect',()=>{s.off('error',no);ok(s);});s.once('error',no);});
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
  static async open(P,web){const h=new Hands();h.s=await (web?web.connect(P):connect(P));h.n=0;h.wait=new Map();let rest='';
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
  AXWebArea:'page',AXTable:'table',AXOutline:'table',AXTabGroup:'tabs',AXToolbar:'toolbar',AXPopover:'popover',AXDateField:'field',AXColorWell:'color',AXProgressIndicator:'progress'};
const SUBKIND={AXTabButton:'tab',AXSwitch:'checkbox',AXToggle:'checkbox',AXDialog:'dialog',AXSystemDialog:'dialog',AXSearchField:'field',AXApplicationAlertDialog:'dialog',AXApplicationDialog:'dialog',AXApplicationAlert:'dialog'};
const IGNORE=new Set(['AXCloseButton','AXFullScreenButton','AXMinimizeButton','AXZoomButton','AXIncrementArrow','AXDecrementArrow','AXIncrementPage','AXDecrementPage']);
export const ACTIVE=new Set(['button','checkbox','radio','field','choice','menu button','link','slider','stepper','menu item','toggle','tab','color']);
const BOX=new Set(['dialog','page','tabs','toolbar','popover','table']);
export const one=s=>String(s??'').replace(/[\uE000-\uF8FF\u200B-\u200F\u2060\uFEFF\uFFFC]/g,'').replace(/\s+/g,' ').trim();   // without icon fonts and invisible marks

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
    const add=(name,extra={})=>{const it={ref:n.i,kind,name,depth,scope,f:n.f,off:n.off,focused:n.fo,selected:n.se,...(n.o?{out:true}:{}),...(n.c?{cov:true}:{}),...(n.fm?{form:n.fm}:{}),...(n.g?{group:n.g}:{}),...(n.lv?{level:n.lv}:{}),...extra};items.push(it);return it;};
    if(kind==='text'||kind==='heading'){const t=(kind==='heading'?'':one(n.v))||own||n.kids.flatMap(texts).join(' ')||one(n.v);if(t)add(t);for(const k of n.kids)if(KIND[k.r]==='link')visit(k,depth,scope);return;}
    if(kind==='row'){const cells=[...new Set(texts(n))].filter(Boolean);const it=add(cells.join(' | ')||own);for(const k of n.kids)below(k,depth+1,[...scope,it]);return;}
    if(kind==='field'){add(one(n.l)||own||one(n.ph)||one(n.h)||(n.r==='AXTextArea'?'text':''),{value:n.v??'',ph:n.ph,secret:n.s==='AXSecureTextField',long:n.len,tail:n.end,...(n.ac?{ac:true}:{}),...(n.area?{area:true}:{})});return;}
    if(kind==='choice'||kind==='menu button'){add(own||one(n.h),{value:one(n.v)||texts(n)[0]||''});if(n.kids.length>1||n.kids[0]?.kids.length>1)for(const k of n.kids)visit(k,depth+1,scope);return;}
    if(kind==='checkbox'||kind==='radio'){add(own||texts(n).join(' ')||one(n.h),{on:n.v==='1'||n.v==='true',mixed:n.v==='2'});return;}
    if(ACTIVE.has(kind)){const it=add(own||one(typeof n.v==='string'&&!/^[\d.]+$/.test(n.v)?n.v:'')||texts(n).join(' ')||one(n.h),kind==='slider'||kind==='stepper'?{value:n.v}:{open:n.ex});
      for(const k of n.kids)if(ACTIVE.has(SUBKIND[k.s]??KIND[k.r])||k.r==='AXMenu')visit(k,depth+1,scope);if(!it.name&&!it.off)it.name=n.kids.map(k=>one(k.d||k.n)).find(Boolean)??'';return;}
    if(kind==='image'){if(own)add(own);}
    else if(BOX.has(kind)){const it=add(own||(kind==='dialog'?texts(n)[0]??'':''),kind==='page'?{url:n.u}:kind==='table'?{rows:n.rows}:{});for(const k of n.kids)visit(k,kind==='table'?depth:depth+1,[...scope,it]);return;}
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
  return items.filter(i=>!used.has(i)&&(i.name||i.value||ACTIVE.has(i.kind)&&i.kind!=='button'||i.kind==='page'||i.kind==='dialog'||i.kind==='table'&&i.rows));
}
export const q=s=>JSON.stringify(s.length>160?s.slice(0,157)+'…':s);
export function line(i){
  const state=[i.off&&'disabled',i.focused&&i.kind==='field'&&'focused',i.selected&&i.kind!=='text'&&'selected',i.open===true&&i.kind==='toggle'&&'open'].filter(Boolean).join(', ');
  const body=i.kind==='text'?q(i.name):i.kind==='field'?`field ${i.name} = ${i.secret?'(hidden)':i.tail?JSON.stringify(String(i.value).trimEnd().slice(-700)):q(String(i.value))}${i.long?` (${i.long} characters)`:''}`:i.kind==='choice'?`choice ${i.name} = ${q(i.value)}`
    :i.kind==='checkbox'||i.kind==='radio'?`${i.kind} ${i.name} [${i.mixed?'mixed':i.on?'on':'off'}]`:i.kind==='slider'||i.kind==='stepper'?`${i.kind} ${i.name} = ${i.value}`:i.kind==='table'?`table ${i.name?q(i.name)+' ':''}${i.rows??'?'} rows`:i.kind==='page'?`page ${q(i.name)}${i.url&&i.url!=='about:blank'?' '+i.url:''}`:`${i.kind} ${i.kind==='row'||i.kind==='dialog'?q(i.name):i.name}`.trim();
  return `${i.pixel||i.bare?'':`#${i.ref} `}${body}${state?` (${state})`:''}`;
}
export function render(items,{find,max=7000,dialog=false}={}){
  let list=items,out=[],size=0,left=0;
  // While a dialog is open, only the dialog can be used. It comes first; after a stop it is all that matters.
  const box=find?null:items.filter(i=>i.kind==='dialog').at(-1);
  if(box){const inside=items.filter(i=>i===box||i.scope.includes(box)),rest=items.filter(i=>!inside.includes(i));if(inside.length>1){list=dialog?inside:[...inside,...rest];if(dialog&&rest.length)out.push(`(behind this dialog: ${rest.length} more items)`);}}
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
const WORDS=['menu button','menu item','button','checkbox','radio','field','choice','link','text','heading','image','slider','stepper','toggle','table','tab','row','dialog','color'];
export function parseTarget(t){
  const s=one(t),n=/^#(\d+)$/.exec(s);if(n)return {ref:Number(n[1]),label:s};
  const w=WORDS.find(k=>s.toLowerCase().startsWith(k+' '));
  return {kind:w,name:plain(w?s.slice(w.length+1):s),whole:plain(s),label:s};
}
/** All items that fit best. More than one means that the agent has to say which one; the engine never guesses. */
export function match(items,target,{verb='click',within,to}={}){
  const t=typeof target==='string'?parseTarget(target):target;
  if(t.ref)return items.filter(i=>i.ref===t.ref).map(i=>({...i,told:true}));
  let pool=items;
  if(within){const boxes=match(items.filter(i=>(i.kind==='row'||BOX.has(i.kind))&&!i.top),within);pool=items.filter(i=>i.scope.some(s=>boxes.includes(s)));
    // A heading stands for everything below it, up to the next heading of its rank.
    if(!boxes.length){const heads=match(items.filter(i=>i.kind==='heading'),within);pool=heads.flatMap(h=>{const k=items.indexOf(h),e=items.findIndex((i,j)=>j>k&&i.kind==='heading'&&(i.level??9)<=(h.level??9));return items.slice(k+1,e<0?undefined:e);});}}
  else{const dialogs=items.filter(i=>i.kind==='dialog');if(dialogs.length){const top=dialogs.at(-1),inside=items.filter(i=>i.scope.includes(top)||i===top||i.kind==='menu item');if(inside.length>1)pool=inside;}}
  const word=typeof to==='string'&&!/^(true|false|on|off|yes|no|0|1)$/i.test(to.trim());                 // A box to tick cannot take a text.
  const fits=i=>verb==='set'&&word&&(i.kind==='checkbox'||i.kind==='radio')?false:verb==='set'?['field','choice','checkbox','radio','slider','stepper'].includes(i.kind):verb==='type'?i.kind==='field':true;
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
const ADDRESS=/^(https?|file):\/\//i,BARE=/^(www\.[^\s/]+|localhost(:\d+)?|[\w-]+(\.[\w-]+)+\/|(\d{1,3}\.){3}\d{1,3}(:\d+)?)(\S*)$/i;
/** What an app name says about a page: {url}, {name}, {} for the last page, or null for a Mac app. */
export function pageOf(app){
  const s=String(app??'').trim();if(ADDRESS.test(s))return {url:s};if(BARE.test(s))return {url:(/^(localhost|127\.)/i.test(s)?'http://':'https://')+s};
  const m=/^(?:web|browser|ego[ -]browser)(?:\s+(.+))?$|^ego$/i.exec(s);if(!m)return null;if(!m[1])return {};return ADDRESS.test(m[1])?{url:m[1]}:{name:m[1]};
}
const web=()=>import('./computer-web.mjs');                                                      // Loaded only when a page is meant.
/**
 * Steps as plain lines, which an agent writes in half the time:
 *   Name = Zoë            Notes += more text       Newsletter = on        Qty in "Apples" = 3
 *   click Save            click Edit in "Zoë"      try click Accept all   wait Profile saved     wait gone Loading
 *   key cmd+s             read table               open https://…         drag A -> B            menu File > Export
 */
const VERB=/^(click|double[ _]click|right[ _]click|hover|open|wait gone|wait|read|scroll|key|press|type|menu|drag|set)(?:\s+(.*))?$/i;
export function stepsOf(text){
  const out=[];
  for(const raw of String(text).split('\n')){
    let l=raw.trim();if(!l||l.startsWith('//'))continue;const s={};
    if(/^try /i.test(l)){s.optional=true;s.timeout_ms=1500;l=l.slice(4).trim();}
    const place=t=>{const m=/^(.*\S)\s+in\s+"([^"]+)"$/.exec(t);if(m)s.in=m[2];return m?m[1]:t;},value=v=>{if(/^".*"$/.test(v))try{return JSON.parse(v);}catch{/* a text with quotes */}return v.replace(/\\n/g,'\n');};
    const a=/^(.+?)\s(\+?=)(?:\s(.*))?$/.exec(l);
    if(a&&!/^(click|wait) |^open \S*[.:]/i.test(l)){out.push({do:a[2]==='='?'set':'type',on:place(a[1].replace(/^(?:set|type) (?=.)/i,'').trim()),to:value((a[3]??'').trim()),...s});continue;}
    const m=VERB.exec(l);if(!m)throw fail('BAD_STEP',`"${l}" is not a step. A line is "Field = value", or begins with click, wait, read, open, key, scroll, menu, hover or drag`);
    let verb=m[1].toLowerCase().replace(' ','_'),rest=(m[2]??'').trim();
    if(verb==='press')verb=/^((cmd|ctrl|alt|shift|option|control|command)\s*\+\s*)*(\S|return|enter|esc|escape|tab|space|delete|backspace|up|down|left|right|home|end|pageup|pagedown|f\d+)$/i.test(rest)?'key':'click';
    if(verb==='wait_gone'){verb='wait';s.gone=true;}
    if(verb==='set'||verb==='type')throw fail('BAD_STEP',`"${l}": write "Field = value", or "Field += more text"`);
    if(verb==='drag'){const d=/^(.+?)\s*(?:->|→)\s*(.+)$/.exec(rest);if(!d)throw fail('BAD_STEP','drag A -> B');out.push({do:'drag',on:d[1],to:d[2],...s});continue;}
    if(!rest&&!/^(wait|scroll)$/.test(verb))throw fail('BAD_STEP',`${verb} what?`);
    const on=/^(open|key|menu)$/.test(verb)?rest:place(rest);out.push({do:verb,...(on?{on}:{}),...s});
  }
  if(!out.length)throw fail('BAD_REQUEST','no steps');if(out.length>200)throw fail('BAD_REQUEST','more than 200 steps in one call');return out;
}
// ---------------------------------------------------------------- doing
const KEYS={command:'cmd',control:'ctrl',option:'alt',opt:'alt',strg:'ctrl','⌘':'cmd','⇧':'shift','⌥':'alt','⌃':'ctrl'};
export function parseKey(k){const parts=String(k).toLowerCase().split('+').map(s=>s.trim()).filter(Boolean),key=String(k).trim().endsWith('++')?'+':parts.pop();return {key,mods:parts.map(m=>KEYS[m]??m)};}
const SETTLE=70;
/** An action on an element. told: the agent named it by number, so it must still show what the agent saw. */
export const on=i=>i.told?{ref:i.ref,told:true}:{ref:i.ref};
export class Run{
  constructor(h,deadline){this.h=h;this.deadline=deadline;this.items=[];this.front=null;this.wrote=new Map();}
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
    this.seq=t.seq;this.windows=t.windows;this.cut=t.truncated;const items=digest(t);if(!all){this.items=items;this.seen=Date.now();}
    // Chrome and Electron build their readable page only when somebody asks. The first look has to give them that moment.
    if(t.waking&&!this.woke){const page=items.find(i=>i.kind==='page');if((!page||!items.some(i=>i.scope.includes(page)))&&(this.waited??=Date.now())+3000>Date.now()&&this.left()){await sleep(120);return this.see({all});}this.woke=true;}
    return items;
  }
  /** A dialog that the agent expected at any moment (dialogs: {"text in it": "button"}). It is answered, and the work goes on. */
  async surprise(){
    const box=this.items.filter(i=>i.kind==='dialog').at(-1);if(!box||!this.dialogs)return false;
    const texts=[box.name,...this.items.filter(i=>i.scope.includes(box)&&!ACTIVE.has(i.kind)).map(i=>i.name)].map(plain),hit=Object.entries(this.dialogs).find(([w])=>texts.some(t=>t.includes(plain(w))));if(!hit)return false;
    const b=match(this.items.filter(i=>i.scope.includes(box)),hit[1]);if(b.length!==1)return false;
    await this.guard(b[0].name,b[0].kind,{},b[0]);try{await this.h.ask('press',on(b[0]));}catch(e){if(e.code!=='STALE_REF')throw e;}(this.answered??=[]).push(`${q(hit[0])}: ${b[0].name}`);await this.change(200);return true;
  }
  /** Programs that draw their own surface have no readable tree. Their text is read from the pixels, on this Mac. */
  async seePixels(){const {texts}=await this.h.ask('ocr',{pid:this.pid,window:this.window,fast:true});return texts.map((t,k)=>({ref:`t${k+1}`,kind:'text',name:one(t.t),depth:0,scope:[],f:t.f,pixel:true}));}
  async change(ms){const r=await this.h.ask('wait',{pid:this.pid,since:this.seq,quietMs:SETTLE,timeoutMs:Math.max(1,Math.min(ms,this.left()))});return r.changed;}
  /** One of the things that fit, if it is clear which; otherwise nothing yet. */
  pick(found,target,verb){
    if(found.length>1&&verb!=='click'&&verb!=='set'&&verb!=='type')return found[0];
    if(found.length===1&&(!found[0].off||verb==='wait'||verb==='read'))return found[0];
    if(found.length>1){const live=found.filter(i=>!i.off);if(live.length===1)return live[0];
      // The same button twice at the same place is one button.
      if(live.length&&live.every(i=>i.f&&live[0].f&&Math.abs(i.f[0]-live[0].f[0])<4&&Math.abs(i.f[1]-live[0].f[1])<4))return live.find(i=>ACTIVE.has(i.kind))??live[0];
      if(live.length)throw fail('AMBIGUOUS',`${live.length} things fit "${target}". Use one of these numbers, or add in: ${live.slice(0,8).map(i=>line({...i,bare:false})).join('; ')}`);}
    return null;
  }
  missing(found,target,within){
    if(found.length)throw fail('DISABLED',`"${target}" is there but disabled`);const box=within?null:this.items.filter(i=>i.kind==='dialog').at(-1);
    if(box)throw fail('NOT_FOUND',`nothing in the open dialog ${q(box.name)} fits "${target}"; it has: ${this.items.filter(i=>i.scope.includes(box)&&ACTIVE.has(i.kind)).slice(0,12).map(line).join('; ')||'nothing to press'}`);
    throw fail('NOT_FOUND',`nothing on the screen fits "${target}"${/^\d+$/.test(target)?`. If this is a number from a look, write it as #${target}`:''}`);
  }
  /** Look, and look again at each change, until the target is there and can be used. */
  async find(target,{verb='click',within,to,timeout=5000,optional=false}={}){
    // Text that is being waited for will appear by itself; searching out of sight and in the picture is slow and comes later.
    const start=Date.now(),end=start+Math.min(timeout,this.left()),patience=this.drawn&&!within?0:verb==='wait'?2500:verb==='read'?600:250;let looked=false,found=[],picture=start+patience,t=parseTarget(target);
    // Field after field of one form needs one look only: the helper compares each element with this look before it acts, and refuses if it changed.
    if(verb==='set'&&this.filling&&!t.ref&&start-this.seen<3000){found=match(this.items,t,{verb,within,to});if(found.length===1&&found[0].kind==='field'&&!found[0].off)return found[0];}
    for(let round=0;;round++){
      found=match(await this.see(),t,{verb,within,to});
      if(!found.length&&await this.surprise())continue;
      const one_=this.pick(found,target,verb);if(one_)return one_;
      if(!looked&&!found.length&&!optional&&Date.now()-start>=Math.min(patience,(end-start)/2)){                   // Perhaps it is there but scrolled out of sight.
        looked=true;
        // Drawn surfaces show text that no tree contains. Reading the picture is quicker than walking everything out of sight.
        if(!within&&verb!=='set'&&verb!=='type'){const px=match(await this.seePixels().catch(()=>[]),t,{verb:'wait'});if(px.length===1){this.drawn=true;return px[0];}}
        const far=match(await this.see({all:true}),t,{verb,within,to});
        if(far.length===1||far.length>1&&(verb==='wait'||verb==='read')){try{await this.h.ask('press',{ref:far[0].ref,action:'AXScrollToVisible'});await this.change(300);const now=match(await this.see(),t,{verb,within,to});return now[0]??far[0];}catch{return far[0];}}
      }
      if(verb==='wait'&&looked&&!within&&Date.now()>picture+900){picture=Date.now();const px=match(await this.seePixels().catch(()=>[]),t,{verb});if(px.length)return px[0];}
      const rest=Math.min(end-Date.now(),this.left());
      if(rest<=0){if(optional)return null;this.missing(found,target,within);}
      await this.change(Math.min(rest,round?400:120));
    }
  }
  /** The real mouse and keyboard, and the front of the screen, belong to the owner. Wait for a quiet moment; give the front back afterwards. */
  async quiet(why){
    for(const end=Date.now()+this.left(this.patient?50000:9000);;){const {idle}=await this.h.ask('idle');if(idle>=1.3)return;if(Date.now()>=end)throw fail('USER_ACTIVE',`${why} needs a moment without the owner's keyboard and mouse. Try again when they pause`);await sleep(120);}
  }
  async toFront(why){
    const {front}=await this.h.ask('idle');if(front===this.pid)return this.quiet(why);
    await this.quiet(why);this.front??=front;const r=await this.h.ask('activate',{pid:this.pid});if(!r.front)throw fail('NOT_IN_FRONT','macOS did not bring the app to the front');await sleep(60);
  }
  /** Real typing: the app in front, the right window in front of it, and the keyboard in the right field. Otherwise nothing is typed. */
  async keyboard(i){await this.toFront('Typing');if(!(await this.h.ask('aim',on(i))).aimed)throw fail('NOT_FOCUSED',`"${i.name}" did not take the keyboard, so nothing was typed`);}
  async giveBack(){if(this.front&&this.front!==this.pid)try{const {front,idle}=await this.h.ask('idle');if(front===this.pid&&idle>0.5)await this.h.ask('activate',{pid:this.front,restore:true});}catch{/* the owner moved on */}this.front=null;}
  async mouse(i,kind,more={}){if(!i.f)throw fail('NO_PLACE',`"${i.name}" has no place on the screen`);await this.toFront('Using the mouse');
    if(!i.pixel){const now=(await this.see()).find(x=>x.ref===i.ref);if(now?.f)i=now;}
    await this.h.ask('mouse',{pid:this.pid,...(i.pixel?{}:on(i)),kind,x:i.f[0]+i.f[2]/2,y:i.f[1]+i.f[3]/2,...more});return 'mouse';}
  async press(i){
    if(i.pixel||i.kind==='image')return this.mouse(i,'click');
    if(i.kind==='choice'||i.kind==='menu button')await this.quiet('Opening a list');
    try{
      if(i.kind==='row'&&i.scope.some(s=>s.kind==='page'))try{        // In web-based apps a row is pressed like a button. If nothing moves, the mouse does it.
        // Only one of the two ways is ever used: a slow program would otherwise get both.
        const {actions}=await this.h.ask('actions',on(i));if(!actions.includes('AXPress'))return this.mouse(i,'click');return this.sure(await this.h.ask('press',on(i)));
      }catch(e){if(e.code!=='NOT_SUPPORTED')throw e;return this.mouse(i,'click');}
      if(i.kind==='row')return this.sure(await this.h.ask('set',{...on(i),attr:'AXSelected',value:true}));
      if(i.kind==='field'){await this.h.ask('focus',on(i));return 'background';}
      return this.sure(await this.h.ask('press',on(i)));
    }catch(e){if(e.code!=='NOT_SUPPORTED')throw e;return this.mouse(i,'click');}
  }
  /** The program took the press but did not answer in time. The press may have worked, so it is never repeated. */
  sure(r){return r.sure===false?'pressed, but the app was too busy to confirm it':'background';}
  /** The words around a button in a dialog: "OK" below "Delete 5 files?" deletes. */
  around(i){const box=i?.scope?.filter(s=>s.kind==='dialog').at(-1);return box?[box.name,...this.items.filter(x=>x.scope.includes(box)&&(x.kind==='text'||x.kind==='heading')).map(x=>x.name)]:[];}
  async guard(name,kind,s,i){if(risky(name,kind,this.around(i)))await this.permit(s,`"${one(name)}"`,'can reach other people, cost money, delete something, grant a right or bind the owner');}
  /** The owner gives full access. Only if they set ask: "chat" in computer.json, such a step waits for their word. */
  permit(s,what,why){if(this.mode==='chat'&&!s.approved)throw fail('NEEDS_APPROVAL',`${what} ${why}. Ask the owner about exactly this. After a yes, send this step again with approved: true`,{what:one(what)});}
  /** Every row of a table, also those out of view, as lines with tabs. */
  async table(s,o){
    const want=plain(one(s.on).replace(/^table\b\s*/i,''));let t;
    for(const end=Date.now()+Math.min(o.timeout,this.left());;){t=(await this.see()).filter(i=>i.kind==='table'&&(!want||plain(i.name).includes(want)));if(t.length||Date.now()>=end)break;await this.change(300);}
    if(!t.length)throw fail('NOT_FOUND',`there is no ${s.on}`);if(t.length>1)throw fail('AMBIGUOUS',`${t.length} tables: ${t.map(line).join('; ')}`);
    const r=await this.h.ask('rows',{ref:t[0].ref,budgetMs:Math.max(500,this.left()-800)}),cell=v=>one(v).replace(/\t/g,' '),text=[r.head?.length?r.head:null,...r.rows].filter(Boolean).map(c=>c.map(cell).join('\t')).join('\n');
    if(text.length>12000){const dir=path.join(runsDir(this.P),'tables');fs.mkdirSync(dir,{recursive:true,mode:0o700});const file=path.join(dir,`${new Date().toISOString().replace(/[:.]/g,'-')}.tsv`);fs.writeFileSync(file,text+'\n',{mode:0o600});return `${r.rows.length} rows${r.cut?` of ${t[0].rows}, the time was over`:''}, saved in ${file}. The first ones:\n${text.slice(0,1500).replace(/\n[^\n]*$/,'')}`;}
    return `${r.rows.length} rows${r.cut?` of ${t[0].rows}, the time was over`:''}\n${text}`;
  }
  /** In chats and web pages a typed Return sends. There a new line is typed with Shift. */
  soft(i){return isChat(this.app?.bundle)||i.scope.some(s=>s.kind==='page');}
  async setValue(i,to,s){
    const want=typeof to==='boolean'||typeof to==='number'?to:String(to);
    if(i.kind==='checkbox'||i.kind==='radio'){const yes=want===true||/^(true|on|yes|1)$/i.test(String(want));if(i.on===yes&&!i.mixed)return 'already so';if(yes)await this.guard(i.name,i.kind,s,i);await this.h.ask('press',on(i));return `now ${yes?'on':'off'}`;}
    if(i.kind==='slider'||i.kind==='stepper'){const r=await this.h.ask('set',{...on(i),value:Number(want)});return 'now '+r.now;}
    if(i.kind==='choice'){
      if(plain(i.value)===plain(want))return 'already so';
      await this.quiet('Opening a list');await this.h.ask('press',on(i));
      // An open list holds the owner's keyboard. If the choice is not in it, close it as soon as the list is complete.
      let count=0,steady=0;for(let end=Date.now()+this.left(2500);;){
        const open=await this.h.ask('openMenu',{pid:this.pid}),t=await this.h.ask('tree',{pid:this.pid,root:open.ref??i.ref}),menu=digest(t).filter(x=>x.kind==='menu item');this.seq=t.seq;const hit=match(menu,{name:plain(want),label:String(want)});
        if(hit.length)try{await this.h.ask('press',{ref:hit[0].ref});return `now ${hit[0].name}`;}catch(e){if(e.code!=='STALE_REF')throw e;}
        if(menu.length!==count){count=menu.length;steady=Date.now();}
        if(Date.now()>=end||count&&Date.now()-steady>500){await this.h.ask('closeMenu',{pid:this.pid}).catch(()=>{});throw fail('NOT_FOUND',`the list has no "${want}"; it has: ${menu.map(x=>x.name).filter(Boolean).slice(0,30).join(' | ')||'nothing readable'}`);}
        await this.change(80);
      }
    }
    // A password field shows only dots, so their number is all that can be checked.
    const same=t=>i.secret?String(t??'').length===want.length:String(t??'').replace(/\r\n?/g,'\n')===want||String(t??'').length>=20000;
    // A web page in the background takes in a new value late. Waiting for it is far better than taking the owner's screen.
    const taken=async()=>{for(const end=Date.now()+this.left(i.scope.some(s=>s.kind==='page')?2500:300);;){if(same((await this.h.ask('read',on(i))).text))return true;if(Date.now()>=end)return false;await sleep(30);}};
    if(i.scope.some(s=>s.kind==='page'))await this.h.ask('focus',on(i)).catch(()=>{});       // Web fields ignore a value while they do not have the focus.
    try{const r=await this.h.ask('set',{...on(i),value:want});if(same(r.now)||await taken())return `= ${i.secret?'(hidden)':q(want)}`;}catch(e){if(e.code!=='NOT_SUPPORTED')throw e;}
    // Some fields accept text only the way a person enters it.
    try{await this.h.ask('focus',on(i));const r=await this.h.ask('insert',{...on(i),text:want,all:true});if(same(r.now)||await taken())return `= ${i.secret?'(hidden)':q(want)}`;}catch(e){if(e.code!=='NOT_SUPPORTED')throw e;}
    await this.keyboard(i);await this.h.ask('key',{pid:this.pid,ref:i.ref,key:'a',mods:['cmd']});await this.h.ask('text',{pid:this.pid,ref:i.ref,text:want,soft:this.soft(i)});await sleep(80);
    const r=await this.h.ask('read',on(i));if(!same(r.text))throw fail('NOT_ACCEPTED',`the field shows ${q(r.text)} instead`);return `= ${i.secret?'(hidden)':q(want)} (typed)`;
  }
  async add(i,s){
    await this.h.ask('focus',on(i));
    const add=String(s.to),now=async()=>String((await this.h.ask('read',on(i))).text??''),before=i.tail?null:await now().catch(()=>null);
    // Two ways in the background: put the text in at the cursor, or give the field its old text plus the new one. Whether it worked is read back,
    // because a field may take the text in late or in its own form ("079 123 45 67"). Typing it as well would write it twice.
    if(before!==null)for(const way of [{op:'insert',text:add},{op:'set',value:before+add}])try{
      if(way.op==='set'&&before.length>=20000)break;
      await this.h.ask(way.op,{...on(i),text:way.text,value:way.value});let t=before;for(const end=Date.now()+this.left(way.op==='insert'?500:1200);(t=await now())===before&&Date.now()<end;)await sleep(40);
      if(t!==before)return t.includes(add)?'background':`now ${q(t.slice(-160))}`;
    }catch(e){if(e.code!=='NOT_SUPPORTED')throw e;}
    await this.keyboard(i);await this.h.ask('text',{pid:this.pid,ref:i.ref,text:String(s.to),soft:this.soft(i)});return 'typed';
  }
  async key(s){
    const {key,mods}=parseKey(s.on);
    if(mods.includes('cmd')&&key.length===1){const code=(mods.includes('shift')?1:0)+(mods.includes('alt')?2:0)+(mods.includes('ctrl')?4:0);
      try{const d=await this.h.ask('shortcut',{pid:this.pid,mods:code,char:key,dry:true});await this.guard(d.title,'menu item',s);const r=await this.h.ask('shortcut',{pid:this.pid,mods:code,char:key});return `menu item ${r.title}`;}catch(e){if(e.code!=='NOT_SUPPORTED')throw e;}}
    if(!mods.length&&(key==='return'||key==='enter'||key==='escape'||key==='esc')){
      const box=(await this.see()).filter(i=>i.kind==='dialog').at(-1);
      if(box){const b=await this.h.ask('link',{ref:box.ref,attr:key[0]==='e'&&key!=='enter'?'AXCancelButton':'AXDefaultButton'});if(b.ref){await this.guard(b.name,'button',s,{scope:[box]});await this.h.ask('press',{ref:b.ref});return `button ${b.name}`;}}
      if(key==='return'||key==='enter'){const f=await this.h.ask('focused',{pid:this.pid});await this.bare(s,key,mods,f);if(f.ref&&f.role==='AXTextField')try{await this.h.ask('press',{ref:f.ref,action:'AXConfirm'});return 'confirmed the field';}catch(e){if(e.code!=='NOT_SUPPORTED')throw e;}}
    }
    await this.bare(s,key,mods,await this.h.ask('focused',{pid:this.pid}));
    await this.toFront('Pressing a key');await this.h.ask('key',{pid:this.pid,key,mods});return 'pressed';
  }
  /** Keys act on whatever has the keyboard. Those whose effect is not known in advance need the owner's word. */
  async bare(s,key,mods,f){
    if(!s.approved){const why=riskyKey(key,mods,f,this.app?.bundle);if(why)await this.permit(s,`the key ${s.on}`,why);}
    if((key==='space'||key===' '||key==='return'||key==='enter')&&!mods.length&&/Button|Link|Menu/.test(f.role??''))await this.guard(f.name??'','button',s);
  }
  /** One step. If the element changed between looking and acting, nothing was done yet: look again. */
  async step(s){for(let k=0;;k++)try{const r=await this.once(s);this.filling=s.do==='set';return r;}catch(e){this.filling=false;if(e.code!=='STALE_REF'||k>=8||this.left()<200)throw e;await this.change(40);}}
  async open(s){
    if(!s.app&&!s.on)throw fail('BAD_STEP','open needs app, or on with a file or web address');
    if(s.app&&!s.on&&await this.use(s.app)&&(await this.see()).length)return `${this.app.name} is open`;
    // Pages open in the browser at hand, otherwise in ego lite, the owner's browser for agents.
  const app=s.app??(ADDRESS.test(s.on??'')?/chrome|chromium|safari|firefox|edge|brave|browser|\bego\b|vivaldi|opera/i.test(`${this.app?.bundle} ${this.app?.name}`)?this.app.name:'ego lite':undefined);
  const r=await this.h.ask('open',{app,target:s.on,front:false}).catch(e=>{if(app==='ego lite'&&!s.app)return this.h.ask('open',{target:s.on,front:false});throw e;});for(let k=0;k<40&&!await this.use(r.pid);k++)await sleep(100);
    this.window=undefined;for(const end=Date.now()+this.left(8000);Date.now()<end;){if((await this.see()).length)break;await this.change(200);}return `opened ${s.on??this.app?.name}`;
  }
  async menu(s){const p=String(s.on).split(/\s*(?:>|→|›)\s*/).filter(Boolean);await this.guard(p.at(-1),'menu item',s);await this.h.ask('menu',{pid:this.pid,path:p});return 'background';}
  async scroll(s,o){
    if(s.on&&!/^(up|down|top|bottom)$/i.test(s.on)){const i=await this.find(s.on,{...o,verb:'wait'});return i?`in view: ${line(i)}`:null;}
    const w=this.items.length?this.items:await this.see(),box=w.filter(i=>i.f).sort((a,b)=>b.f[2]*b.f[3]-a.f[2]*a.f[3])[0];const big=/top|bottom/i.test(s.on??'')?100000:600;return this.mouse(box,'scroll',{dy:/up|top/i.test(s.on??'')?-big:big});
  }
  async text(i){const r=await this.h.ask('read',{...on(i),end:i.tail});return (r.text||i.name)+(r.length>20000?`\n… ${r.length} characters in all`:'');}
  async double(i){try{await this.h.ask('press',{...on(i),action:'AXOpen'});return 'background';}catch(e){if(e.code!=='NOT_SUPPORTED')throw e;}return this.mouse(i,'double');}
  async context(i){await this.quiet('Opening a menu');try{await this.h.ask('press',{...on(i),action:'AXShowMenu'});return 'background';}catch(e){if(e.code!=='NOT_SUPPORTED')throw e;}return this.mouse(i,'right');}
  async drag(i,b){return this.mouse(i,'drag',{x2:b.f[0]+b.f[2]/2,y2:b.f[1]+b.f[3]/2});}
  async hover(i){return this.mouse(i,'move');}
  /** After a step: time for the app to react, so that the next step sees the dialog that the click opens. */
  async settled(s,{last,note,next}){
    if(s.do==='wait'||s.do==='read'||s.do==='set'&&next?.do==='set')return;
    // Text in a field needs no such pause: the next step looks and waits by itself.
    await this.change(last?(note?80:450):s.do==='set'?30:160);
  }
  /** Let slow reactions of the app arrive before the answer: a dialog, a new text. */
  async rest(){for(let n=0;n<3&&await this.change(120);n++)await this.see();}
  async once(s){
    const o={within:s.in,timeout:s.timeout_ms??5000,optional:s.optional};
    if(s.do==='open')return this.open(s);
    if(!this.pid)throw fail('NO_APP','name the app, or begin with a step that opens one');
    if(s.do==='wait'){
      if(!s.on){await this.see();await this.change(s.timeout_ms??1000);return 'waited';}
      if(s.gone){for(const end=Date.now()+Math.min(o.timeout,this.left());;){if(!match(await this.see(),s.on,{verb:'wait',within:s.in}).length)return `"${s.on}" is gone`;if(Date.now()>=end)throw fail('STILL_THERE',`"${s.on}" is still there`);await this.change(Math.min(400,end-Date.now()));}}
      const i=await this.find(s.on,{...o,verb:'wait',timeout:s.timeout_ms??15000});return i?`there: ${line(i)}`:null;
    }
    if(s.do==='menu')return this.menu(s);
    if(s.do==='key')return this.key(s);
    if(s.do==='scroll')return this.scroll(s,o);
    if(!s.on)throw fail('BAD_STEP',`${s.do} needs on`);
    if(s.do==='set'){if(s.to===undefined)throw fail('BAD_STEP','set needs to');const i=await this.find(s.on,{...o,verb:'set',to:s.to});if(!i)return null;const r=await this.setValue(i,s.to,s);if(i.kind!=='slider'&&i.kind!=='stepper')this.wrote.set(i.ref,s.to);return r;}
    if(s.do==='type'){const i=await this.find(s.on,{...o,verb:'type'});return i?this.add(i,s):null;}
    if(s.do==='read'&&/^table\b/i.test(one(s.on)))return this.table(s,o);
    if(s.do==='read'){const i=await this.find(s.on,{...o,verb:'read'});if(!i)return null;return i.pixel||i.kind==='row'||i.bare?i.name:this.text(i);}
    const i=await this.find(s.on,o);if(!i)return null;await this.guard(i.name,i.kind,s,i);
    if(s.do==='click')return this.press(i);
    if(s.do==='double_click')return this.double(i);
    if(s.do==='right_click')return this.context(i);
    if(s.do==='hover')return this.hover(i);
    if(s.do==='drag'){const b=await this.find(String(s.to),{timeout:o.timeout,verb:'wait'});if(/trash|\bbin\b|papierkorb|corbeille|cestino/i.test(b.name))await this.permit(s,`dropping "${one(i.name)}" on ${one(b.name)}`,'deletes it');return this.drag(i,b);}
    throw fail('BAD_STEP',`unknown step ${s.do}`);
  }
}
const short=s=>[s.do,s.app&&q(s.app),s.on!==undefined&&q(String(s.on)),s.in&&'in '+q(s.in)].filter(Boolean).join(' ');
const fill=(v,vars)=>typeof v==='string'?v.replace(HOLE,(_,k)=>{if(vars?.[k]===undefined)throw fail('MISSING_VALUE',`this needs a value for ${k}`);return String(vars[k]);}):v;
/** Everything in view, and for a page also what can be used further down, as long as it fits. */
const show=async(run,items,o)=>{
  if(!run.web||o.find)return render(items,o);const {viewOf}=await web(),{view,more}=viewOf(items,o.all),max=o.max??7000,a=render(view,{...o,max});
  if(!more.length||o.dialog&&items.some(i=>i.kind==='dialog')||a.length>max-200)return a+(more.length&&!o.dialog?`\n(${more.length} more further on the page; steps find them by name)`:'');return `${a}\nFurther on the page:\n${render(more,{max:max-a.length})}`;
};
const flowFile=(P,name)=>{if(!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name))throw fail('BAD_NAME','a flow name has small letters, digits and hyphens');return path.join(helperPaths(P).flows,name+'.json');};
export function listFlows(P){let dir=helperPaths(P).flows,out=[];try{for(const f of fs.readdirSync(dir).filter(f=>f.endsWith('.json')).sort())try{const d=JSON.parse(fs.readFileSync(path.join(dir,f)));out.push(`${f.slice(0,-5)}: ${d.steps.length} steps in ${d.app??'the opened app'}${d.vars?.length?', needs '+d.vars.join(', '):''}`);}catch{/* not a flow */}}catch{/* none yet */}return out;}

/** What an app shows. Without an app: which apps are open, and the saved flows. */
export async function look(args,P){
  if(pageOf(args.app))return lookAtPage(args,P);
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
    await h.ask('told',{refs:items.filter(i=>!i.pixel).map(i=>i.ref)}).catch(()=>{});out.head.ms=Date.now()-started;return out;
  }finally{h.close();}
}
async function lookAtPage(args,P){
  const started=Date.now(),w=await web(),h=await Hands.open(P,w),run=new w.WebRun(h,started+18000);
  try{
    run.name=args.window;run.who=String(process.pid);await run.start(P);await run.use(args.app,{write:false});if(run.opened)await h.ask('settle',{since:0,last:true,max:2500});
    const items=await run.see(),out={computer:true,head:{app:run.app.name,window:run.page.title,...(run.cut?{cut:true}:{}),ms:0},text:await show(run,items,{find:args.find,max:args.maxChars??7000,all:!!args.all})};
    if(args.picture){if(run.rules.words.length)throw fail('APP_BLOCKED','there are no pictures while blockWords is set');const s=await h.ask('shot',{maxWidth:1200});out.imageBlocks=[{mimeType:'image/jpeg',data:s.jpeg}];}
    await h.ask('told',{refs:items.map(i=>i.ref)});out.head.ms=Date.now()-started;return out;
  }finally{run.end();h.close();}
}
const HOLE=/\{\{\s*([\w. -]+?)\s*\}\}/g;
const filled=(steps,vars)=>steps.map(s=>Object.fromEntries(Object.entries(s).map(([k,v])=>[k,fill(v,vars)])));
/**
 * Run steps. Stops at the first one that does not work and shows the screen at that moment, so that the agent can go on from there.
 * With each, the steps run once for every record. That, and anything longer than one call can wait, is done by a process of its own (computer-runs.mjs).
 */
export async function act(args,P,config={}){
  if(args.run)return follow(args,P);
  const started=Date.now();let {app,steps}=args,saved;
  if(args.flow){try{saved=JSON.parse(fs.readFileSync(flowFile(P,args.flow)));}catch(e){if(e.code==='BAD_NAME')throw e;throw fail('NO_SUCH_FLOW',`there is no flow ${args.flow}; saved are: ${listFlows(P).map(l=>l.split(':')[0]).join(', ')||'none'}`);}
    app??=saved.app;}
  if(typeof steps==='string')steps=stepsOf(steps);if(saved)steps=[...saved.steps,...(steps??[])];
  if(!steps?.length)throw fail('BAD_REQUEST','steps, flow or run');
  if(args.save)flowFile(P,args.save);
  const plan={app,fresh:!!saved||args.each!==undefined,window:args.window,steps,vars:args.vars,dialogs:{...saved?.dialogs,...args.dialogs},maxChars:args.maxChars,onFail:args.on_fail,parallel:args.parallel};
  if(args.parallel>1&&(!args.each||!pageOf(app)))throw fail('BAD_REQUEST','parallel works for records (each) on a web page: app needs an address');
  if(args.each!==undefined){
    plan.each=records(args.each,p=>allowed(p,config));
    // A missing value shows before the first record, not in the middle of the work.
    const need=new Set([...JSON.stringify(steps).matchAll(HOLE)].map(m=>m[1]));plan.each.forEach((r,k)=>{for(const n of need)if(r[n]===undefined&&args.vars?.[n]===undefined)throw fail('MISSING_VALUE',`record ${k+1} has no value for ${n}`);});
  }else plan.steps=saved||args.vars?filled(steps,args.vars):steps;
  const keep=()=>{const keepSteps=steps.map(({approved,...s})=>s),vars=[...new Set([...JSON.stringify(keepSteps).matchAll(HOLE)].map(m=>m[1]))];
    fs.mkdirSync(path.dirname(flowFile(P,args.save)),{recursive:true,mode:0o700});fs.writeFileSync(flowFile(P,args.save),JSON.stringify({app,steps:keepSteps,vars,...(args.dialogs?{dialogs:args.dialogs}:{}),savedAt:new Date().toISOString()},null,1),{mode:0o600});};
  if(plan.each||args.timeout_ms>20000){
    plan.limitMs=args.timeout_ms>20000?args.timeout_ms:undefined;const run=launch(plan,args,P),r=await follow({run,maxChars:args.maxChars,timeout_ms:Math.min(args.timeout_ms??18000,18000)},P);if(args.save&&r.head.state==='done'){keep();r.head.saved=args.save;}return r;}
  const out=await perform(plan,P,{deadline:started+(args.timeout_ms??18000)});if(args.save&&out.head.state==='done'){keep();out.head.saved=args.save;}
  out.head.ms=Date.now()-started;return out;
}
/** What a step brought, if it is more than the step itself said. A step without a line simply worked. */
const news=(n,s,r)=>{
  if(r===null)return `${n+1} skipped, not there: ${short(s)}`;if(s.do==='read')return `${n+1} ${short(s)}: ${r}`;
  const t=String(r??'');if(!t||/^(background|mouse|there: .*|already so|pressed|waited|confirmed the field|opened .*|.* is open|now \w+:\/\/.*|".*" is gone|answered the dialog)$/s.test(t))return '';
  const as=plain(t.replace(/^(= |now )/,'').replace(/ \(typed\)$/,'')),to=s.to===undefined?null:plain(typeof s.to==='boolean'?(s.to?'on':'off'):s.to);
  return to!==null&&(as===to||/^(on|off)$/.test(as)||as===plain(q(String(s.to)))||as==='(hidden)')?'':`${n+1} ${short(s)}: ${t}`;
};
/** Does it still show what the agent put in? Then there is nothing to report; if the app changed it, there is. */
const asSet=(i,to)=>i.kind==='checkbox'||i.kind==='radio'?i.on===(to===true||/^(true|on|yes|1)$/i.test(String(to))):i.secret||plain(i.value)===plain(to);
const FATAL=/^(STOPPED_BY_OWNER|PAUSED_BY_OWNER|NEEDS_APPROVAL|HELPER_GONE|APP_NOT_RUNNING|APP_BLOCKED|APP_LOOK_ONLY|OUT_OF_TIME)$/;
/**
 * The work itself. note writes the journal of a long run; without it, this is one call.
 * With parallel, several lanes take the records one by one, each in a page of its own. Each record still has its own begin and end in the journal.
 */
export async function perform(plan,P,{deadline=Infinity,note,skip=new Set(),failed=0,stopped=()=>false}={}){
  const page=pageOf(plan.app)??(!plan.app&&plan.steps[0]?.do==='open'?pageOf(plan.steps[0].app??plan.steps[0].on):null),w=page?await web():null;
  const started=Date.now(),list=plan.each??[null],limit=()=>Date.now()+(plan.limitMs??60000),todo=list.map((_,k)=>k).filter(k=>!skip.has(k)),begun={n:0};let halt=null;
  const lane=async number=>{
    const h=await Hands.open(P,w),run=new (w?w.WebRun:Run)(h,Math.min(deadline,started+(plan.limitMs??(note?60000:20000))));
    let {app}=plan,first=plan.steps,done=0,said=[],error=null,at=-1,before=[],steps=first,step,used=false;
    run.P=P;run.patient=!!note;run.window=plan.window;run.dialogs=plan.dialogs;
    try{
      if(w){run.name=plan.window?plan.window+(number?' '+(number+1):''):undefined;run.window=undefined;run.who=(note?`run ${number} `:'')+process.pid;await run.start(P);if(app)await run.use(app,{fresh:plan.fresh});if(app&&!run.opened)before=await run.see();}
      else{const b=await h.ask('begin');run.mode=b.ask;
        if(app){if(!await run.use(app)){if(first[0].do!=='open')first=[{do:'open',app},...first];}else before=await run.see();}}
      while(todo.length&&!halt){
        if(stopped()){error=halt=fail('STOPPED','the run was stopped before this record');break;}
        const k=todo.shift();begun.n++;if(note){run.deadline=limit();note({begin:k});}
        const t0=Date.now();done=0;said=[];error=null;at=-1;run.reads=[];
        if(w&&used&&page.url&&app)try{await run.use(app,{fresh:true});}catch(e){if(!e.code)throw e;error=e;at=0;steps=first;}      // Each record begins on the page as it is when opened.
        if(!error)try{steps=list[k]?filled(used?plan.steps:first,{...plan.vars,...list[k]}):first;}catch(e){error=e;at=0;}
        used=true;
        if(!error)for(const [n,s] of steps.entries()){
          if(run.left()<=0){error=fail('OUT_OF_TIME',note?'the time for this run is over':'the time for this call is over; send the remaining steps in a new call, or give a longer timeout_ms');at=n;break;}
          if(note&&s.do!=='wait'&&s.do!=='read')note({step:n+1,of:steps.length,do:short(s),k},false);
          try{
            if(s.do==='wait')await run.giveBack();                             // Waiting needs nobody's screen.
            const t1=Date.now(),r=await run.step(s);if(!before.length&&s.do==='open'&&!w)before=run.items;if(s.do==='read')run.reads.push(r??'');
            const answered=run.answered?.length?`answered the dialog ${run.answered.join(', ')}`:'';run.answered=null;done++;
            if(r!==null)await run.settled(s,{last:n===steps.length-1,note:!!note,next:steps[n+1]});
            const ms=Date.now()-t1;said.push(...[news(n,s,r)||(ms>1500&&steps.length>1?`${n+1} ${short(s)}: took ${(ms/1000).toFixed(1)} s`:''),answered,...(run.notes?.splice(0)??[])].filter(Boolean));
          }catch(e){if(!e.code)throw e;error=e;at=n;break;}
        }
        step=error&&at>=0?short(steps[at]):undefined;
        if(error&&run.pid&&!w)await h.ask('closeMenu',{pid:run.pid}).catch(()=>{});
        if(note){
          // Nothing of this record was done yet if its first step could not even begin.
          note({end:k,state:error?'failed':'ok',ms:Date.now()-t0,...(run.reads.length?{read:run.reads}:{}),...(error?{step,why:error.message,code:error.code}:{})});
          if(error)failed++;
          if(error&&plan.onFail==='next'&&!FATAL.test(error.code)){error=null;if(failed>=10&&failed>begun.n*0.5)error=fail('TOO_MANY_FAILURES',`${failed} records failed; the steps do not fit`);}
        }
        if(error){halt??=error;break;}
      }
      await run.giveBack();
      let after=[],shown='';
      if(run.pid&&(!note||error&&error===halt||!plan.each)){
        // Let slow reactions of the app arrive before the answer: a dialog, a new text.
        if(!error&&steps.at(-1).do!=='wait')await run.rest();
        after=await run.see().catch(()=>[]);const own=run.wrote,d=error||run.moved?.(before)?null:difference(before,own.size?after.map(i=>own.has(i.ref)&&asSet(i,own.get(i.ref))?before.find(b=>b.ref===i.ref)??i:i):after);await h.ask('told',{refs:after.map(i=>i.ref)}).catch(()=>{});
        shown=d===null?(error?'Screen now:\n':'New screen:\n')+await show(run,after,{max:plan.maxChars??5000,dialog:!!error}):d.length?(own.size?'Also changed:\n':'Changed:\n')+d.slice(0,60).join('\n')+(d.length>60?`\n… ${d.length-60} more`:''):own.size?'Nothing else changed.':'Nothing visible changed.';
      }
      return {error,out:{computer:true,head:{state:error?(error.code==='NEEDS_APPROVAL'?'needs_approval':'stopped'):'done',steps:`${done}/${steps.length}`,ms:Date.now()-started,...(error?{at:at+1,step,code:error.code,why:error.message}:{}),...(w&&run.app?{app:run.app.name}:{}),...(run.windows?.length?{window:run.windows[0].title}:{})},text:[...said,shown].filter(Boolean).join('\n')}};
      // The pages of a list of records have done their work. After a failure the page stays, so that somebody can look at it.
    }finally{if(w&&note&&plan.each&&!error)await h.ask('close').catch(()=>{});run.end?.();h.close();}
  };
  const lanes=note&&w?Math.min(plan.parallel??1,todo.length,6):1,all=await Promise.allSettled(Array.from({length:Math.max(1,lanes)},(_,n)=>lane(n).catch(e=>{halt??=e;throw e;})));
  const crash=all.find(r=>r.status==='rejected'),ends=all.filter(r=>r.status==='fulfilled').map(r=>r.value);if(crash)throw crash.reason;
  return (ends.find(e=>e.error&&e.error===halt)??ends.find(e=>e.error)??ends[0]).out;
}
