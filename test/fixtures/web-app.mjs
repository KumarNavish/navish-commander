/** Pages with everything that usually stops automation: controls drawn by scripts, slow servers, lists that sort themselves, dialogs, frames, new tabs. */
import http from 'node:http';import {setTimeout as sleep} from 'node:timers/promises';
const page=(title,body,script='')=>`<!doctype html><meta charset=utf-8><title>${title}</title><style>body{font:15px system-ui;margin:20px}.pop{position:absolute;background:#fff;border:1px solid #888;z-index:9}.opt{padding:4px 12px;cursor:pointer}.sw{display:inline-block;width:34px;height:18px;background:#ccc}.sr{position:absolute;opacity:0;width:0;height:0}[hidden]{display:none!important}.over{position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:50}.box{position:fixed;left:200px;top:150px;width:400px;background:#fff;padding:20px;z-index:60}</style>${body}<script>const $=s=>document.querySelector(s),log=window.log=t=>{const p=document.createElement('p');p.textContent=t;$('#log').append(p)};${script}</script>`;
const CITIES=['Zürich HB','Zürich Flughafen','Zug','Zofingen','Basel SBB','Bern','Biel'];
const PAGES={
  '/widgets':()=>page('Widgets',`<h1>Widgets</h1>
<p>Controlled <label>Name <input id=react></label> <span id=mirror></span></p>
<p><span id=lab1>Country</span> <button id=radix role=combobox aria-expanded=false aria-labelledby="lab1 radixv"><span id=radixv>Pick one</span></button></p>
<p>Station <input id=ac role=combobox aria-autocomplete=list aria-label="Station" autocomplete=off></p><div id=acl class=pop role=listbox hidden></div>
<p><label><input type=checkbox id=sw class=sr><span class=sw></span> Dark mode</label></p>
<p><input type=file id=file aria-label="Attachment"></p>
<div id=ce contenteditable aria-label="Message" style="border:1px solid #999;min-height:40px;width:300px"></div>
<p><label>Birthday <input type=date id=date></label> <label>Volume <input type=range id=range min=0 max=100 value=10></label> <label>Amount <input id=masked></label></p>
<p><div id=divbtn class=opt style="display:inline-block">Div button</div> <button id=late disabled>Late button</button> <button id=confirm>Delete account</button> <button id=prompt>Rename</button></p>
<div id=menuhost style="display:inline-block"><span tabindex=0>Products</span><div id=hovermenu class=pop hidden><a href="#x" id=hoverlink>Hidden offer</a></div></div>
<x-card></x-card><x-link><b>Slotted offer</b></x-link><iframe id=fr src="/frame" style="width:320px;height:90px" title="Inner"></iframe>
<p><a href="/second" target=_blank>Open report</a> <a href="/file.csv">Download</a></p>
<div draggable=true id=drag style="width:80px;background:#fc9">Parcel</div><div id=drop style="width:120px;height:40px;background:#9cf">Shelf</div>
<div id=ctx style="width:160px;background:#eee;cursor:pointer">Right click me</div><canvas id=cv width=120 height=50 style="border:1px solid"></canvas>
<ul id=todo></ul><div style="height:1500px"></div><button id=far>Far away</button><div id=log></div>`,`
let real='';$('#react').addEventListener('input',e=>{real=e.target.value.toUpperCase()===e.target.value?e.target.value:e.target.value;$('#mirror').textContent='Hello '+real});
const track=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');let tracked='';Object.defineProperty($('#react'),'value',{configurable:true,get(){return track.get.call(this)},set(v){tracked=v;track.set.call(this,v)}});
$('#radix').addEventListener('pointerdown',()=>setTimeout(()=>{const l=document.createElement('div');l.className='pop';l.setAttribute('role','listbox');l.style.cssText='left:300px;top:60px';for(const c of ['Austria','Germany','Switzerland']){const o=document.createElement('div');o.className='opt';o.setAttribute('role','option');o.textContent=c;o.addEventListener('pointerup',()=>{$('#radixv').textContent=c;l.remove();log('country '+c)});l.append(o)}document.body.append(l)},60));
let timer,n=0;$('#ac').addEventListener('input',()=>{clearTimeout(timer);const k=++n;timer=setTimeout(async()=>{const r=await(await fetch('/cities?q='+encodeURIComponent($('#ac').value))).json();if(k!==n)return;$('#acl').hidden=!r.length;$('#acl').replaceChildren(...r.map(c=>{const o=document.createElement('div');o.className='opt';o.setAttribute('role','option');o.textContent=c;o.onmousedown=e=>{e.preventDefault();$('#ac').value=c;$('#acl').hidden=true;log('station '+c)};return o}))},200)});
$('#sw').onchange=e=>log('dark '+e.target.checked);$('#file').onchange=e=>log('file '+e.target.files[0].name);$('#date').onchange=e=>log('date '+e.target.value);$('#range').onchange=e=>log('volume '+e.target.value);
$('#masked').addEventListener('input',e=>{const d=e.target.value.replace(/\\D/g,'');e.target.value=d.replace(/\\B(?=(\\d{3})+$)/g,"'")});
$('#divbtn').onclick=()=>log('div clicked');setTimeout(()=>{$('#late').disabled=false},600);$('#late').onclick=()=>log('late clicked');
$('#confirm').onclick=()=>log(confirm('Delete everything?')?'deleted':'kept');$('#prompt').onclick=()=>log('renamed '+prompt('New name','old'));
$('#menuhost').onmouseenter=()=>$('#hovermenu').hidden=false;$('#menuhost').onmouseleave=()=>$('#hovermenu').hidden=true;$('#hoverlink').onclick=()=>log('offer');
customElements.define('x-link',class extends HTMLElement{connectedCallback(){const r=this.attachShadow({mode:'open'});r.innerHTML='<div><span><a href="#slot"><slot></slot></a></span></div>';r.querySelector('a').onclick=()=>log('slotted')}});customElements.define('x-card',class extends HTMLElement{connectedCallback(){const r=this.attachShadow({mode:'open'});r.innerHTML='<label>Shadow field <input id=s></label><button>Shadow button</button>';r.querySelector('button').onclick=()=>log('shadow '+r.querySelector('#s').value)}});
$('#drag').ondragstart=e=>e.dataTransfer.setData('text','parcel');$('#drop').ondragover=e=>e.preventDefault();$('#drop').ondrop=e=>log('dropped '+e.dataTransfer.getData('text'));
$('#ctx').oncontextmenu=e=>{e.preventDefault();log('context')};$('#cv').onclick=e=>log('canvas '+e.isTrusted);$('#far').onclick=()=>log('far clicked');
for(const t of ['Buy milk','Call Anna','Pay rent']){const l=document.createElement('li');l.innerHTML='<input type=checkbox><label></label> <button aria-label="Remove">×</button>';l.querySelector('label').textContent=t;l.querySelector('button').onclick=()=>{l.remove();log('removed '+t)};$('#todo').append(l)}`),
  '/frame':()=>'<!doctype html><body><label>Inner field <input id=i></label><button onclick="parent.log(\'inner \'+i.value)">Inner button</button>',
  '/second':()=>page('Report','<h1>Report 7</h1><a href="/second">Again</a><button onclick="window.close()">Close report</button><div id=log></div>'),
  '/approve':()=>page('Question','<p>The agent wants to run a command</p><button>Allow once</button><button>Deny</button><button>Send</button><div id=log></div>'),
  '/shop':()=>page('Shop',`<div class=over id=ov><div class=box><p>We value your privacy</p><button id=acc>Accept all</button></div></div><h1>Shop</h1><div id=cards></div><p id=total>Cart: 0</p><button id=pay>Checkout</button><div id=log></div>`,`
$('#acc').onclick=()=>{$('#ov').style.opacity=0;setTimeout(()=>$('#ov').remove(),150)};let c=0;for(const [n,p] of [['Apples','3.20'],['Bread','4.10'],['Cheese','8.90']]){const d=document.createElement('div');d.className='card';d.innerHTML='<h3>'+n+'</h3><span>CHF '+p+'</span> <button>Add to cart</button>';d.querySelector('button').onclick=()=>{c++;$('#total').textContent='Cart: '+c;log('added '+n)};$('#cards').append(d)}
$('#pay').onclick=()=>{const m=document.createElement('div');m.innerHTML='<div class=over></div><div class=box role=dialog aria-modal=true aria-label="Confirm order"><p>Order '+c+' things?</p><button>Cancel</button><button id=ok>Checkout</button></div>';document.body.append(m);m.querySelector('#ok').onclick=()=>{m.remove();log('ordered '+c)};m.querySelector('button').onclick=()=>m.remove()}`),
};
export async function startApp({delay=150}={}){
  const seen=[],saved=[],busy={now:0,most:0};
  const server=http.createServer(async(q,r)=>{const u=new URL(q.url,'http://x'),p=u.pathname;seen.push(q.method+' '+q.url);r.setHeader('content-type','text/html; charset=utf-8');
    if(p==='/cities'){await sleep(delay);r.setHeader('content-type','application/json');const w=u.searchParams.get('q').toLowerCase();return r.end(JSON.stringify(w?CITIES.filter(c=>c.toLowerCase().startsWith(w)):[]));}
    if(p==='/list'){await sleep(delay);const n=Number(u.searchParams.get('p')??1);return r.end(page('List '+n,`<h1>Page ${n}</h1><ul>${[1,2,3].map(k=>`<li><a href="/item?n=${n}${k}">Item ${n}${k}</a></li>`).join('')}</ul><a href="/list?p=${n+1}">Next</a><div id=log></div>`));}
    if(p==='/spa')return r.end(page('Single page',`<h1 id=h>Page 1</h1><ul id=l><li>Row 1</li></ul><button id=n>Next</button><div id=log></div>`,`let k=1;$('#n').onclick=async()=>{const r=await(await fetch('/data?p='+(k+1))).json();k=r.p;$('#h').textContent='Page '+k;$('#l').innerHTML='<li>Row '+k+'</li>'}`));
    if(p==='/data'){await sleep(delay);r.setHeader('content-type','application/json');return r.end(JSON.stringify({p:Number(u.searchParams.get('p'))}));}
    if(p==='/form'){if(q.method==='POST'){let b='';for await(const d of q)b+=d;const f=new URLSearchParams(b);busy.most=Math.max(busy.most,++busy.now);await sleep(delay);busy.now--;saved.push(f.get('name')+' '+f.get('plan'));return r.end(page('Saved',`<h1>Saved</h1><p>${f.get('name')} / ${f.get('plan')}</p><div id=log></div>`));}
      return r.end(page('Form','<form method=post action="/form"><label>Name <input name=name required></label><fieldset><legend>Plan</legend><label><input type=radio name=plan value=free checked> Free</label><label><input type=radio name=plan value=pro> Pro</label></fieldset><label>Password <input type=password name=pw></label><button>Save</button></form><div id=log></div>'));}
    if(p==='/file.csv'){r.setHeader('content-type','text/csv');r.setHeader('content-disposition','attachment; filename="file.csv"');return r.end('a,b\n1,2\n');}
    if(PAGES[p])return r.end(PAGES[p]());r.statusCode=404;r.end(page('Not found','<h1>Not found</h1><div id=log></div>'));});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));return {url:`http://127.0.0.1:${server.address().port}`,seen,saved,get most(){return busy.most;},stop:()=>new Promise(ok=>{server.closeAllConnections();server.close(ok);})};
}
