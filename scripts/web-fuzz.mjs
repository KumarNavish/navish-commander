#!/usr/bin/env node
/**
 * Random work on a page that never stands still. Rows change places and keep their elements, windows come up over the buttons, buttons are off for a moment,
 * the page is drawn anew in the middle of a step. The page itself writes down what was really pressed and typed, and for whom. That record is compared with the plan.
 *   node scripts/web-fuzz.mjs [tasks] [seed] [restlessness 1-10]
 */
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {startChrome} from '../test/fixtures/chrome.mjs';
const [tasks=200,seed0=1,rest=5]=process.argv.slice(2).map(Number),dir=fs.mkdtempSync(path.join(os.tmpdir(),'nc-fuzz-')),sock=path.join(dir,'w.sock');process.env.NAVISH_WEB_SOCKET=sock;
const {serve}=await import('../runtime/app/src/web-hands.mjs'),{act}=await import('../runtime/app/src/computer.mjs'),{paths,ensureBase}=await import('../runtime/app/src/config.mjs');
const P=ensureBase({...paths(),stateRoot:dir,configRoot:dir,dataRoot:dir}),browser=await startChrome(),server=serve({socket:sock,browser});await server.ready;
let seed=seed0;const rnd=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/2**32;},pick=l=>l[Math.floor(rnd()*l.length)];
const NAMES=['Ada','Ben','Cleo','Dora','Emil','Fay','Gus','Hana','Ivo','Jil','Kai','Lea'];
const html=(style)=>`<!doctype html><meta charset=utf-8><title>Restless</title><style>.over{position:fixed;inset:0;background:#0003;z-index:5}td,.c{padding:3px 8px}</style><h1>People</h1><div id=l></div><label>Note <input id=note></label> <button id=save>Save</button><p id=clock></p><script>
const truth=window.truth=[],style=${style},chaos=${rest};let data=${JSON.stringify(NAMES)}.map(n=>({n,q:'',on:false,off:false}));const L=document.getElementById('l');let rows=[];
const make=()=>{L.replaceChildren();rows=[];const t=style?null:document.createElement('table');if(t)L.append(t);data.forEach((_,k)=>{let r;if(style){r=document.createElement('div');r.className='c';r.innerHTML='<b></b> <span></span> <button>Edit</button><button>Delete</button> <input type=checkbox aria-label="Active">';L.append(r);}else{r=t.insertRow();r.innerHTML='<td><b></b><td><span></span><td><button>Edit</button><button>Delete</button><td><input aria-label="Qty" size=4><td><input type=checkbox aria-label="Active">';}
 const [e,d]=r.querySelectorAll('button'),q=r.querySelector('input[size]'),c=r.querySelector('[type=checkbox]');
 e.onclick=()=>truth.push('Edit '+data[k].n);d.onclick=()=>truth.push('Delete '+data[k].n);c.onclick=()=>{data[k].on=c.checked;truth.push('Active '+data[k].n+' '+c.checked)};if(q)q.oninput=()=>{data[k].q=q.value;truth.push('Qty '+data[k].n+' '+q.value)};rows.push(r)})};
const draw=()=>data.forEach((d,k)=>{const r=rows[k];r.querySelector('b').textContent=d.n;r.querySelector('span').textContent='person';const [e]=r.querySelectorAll('button');e.disabled=d.off;const q=r.querySelector('input[size]');if(q&&q.value!==d.q)q.value=d.q;r.querySelector('[type=checkbox]').checked=d.on});
make();draw();note.onchange=()=>truth.push('Note '+note.value);save.onclick=()=>truth.push('Save');
const R=Math.random,tick=()=>{const x=R();if(x<.1*chaos/2){const i=Math.floor(R()*12),j=Math.floor(R()*12);[data[i],data[j]]=[data[j],data[i]];draw()}else if(x<.12*chaos/2){data.sort(()=>R()-.5);draw()}else if(x<.13*chaos/2){make();draw()}else if(x<.15*chaos/2){const d=data[Math.floor(R()*12)];d.off=true;draw();setTimeout(()=>{d.off=false;draw()},60)}
 else if(x<.157*chaos/2&&!document.querySelector('.over')){const o=document.createElement('div');o.className='over';document.body.append(o);setTimeout(()=>o.remove(),R()*120)}else clock.textContent=Date.now();setTimeout(tick,R()*30)};tick();</script>`;
for(const s of [0,1])fs.writeFileSync(path.join(dir,s+'.html'),html(s));
const sum={tasks:0,steps:0,wrong:0,twice:0,missing:0,stops:0,codes:{}},t0=Date.now();
const truthOf=async name=>{const t=server.pages.tabs.find(t=>t.name===name);return JSON.parse((await t.raw.cdp('Runtime.evaluate',{expression:'JSON.stringify(truth.splice(0))',returnByValue:true})).result.value);};
for(let n=0;n<tasks;n++){
  const style=n%2,steps=[],want=[];let on={};
  for(let k=2+Math.floor(rnd()*7);k>0;k--){const who=pick(NAMES),x=rnd();
    if(x<.35){steps.push(`click Edit in "${who}"`);want.push('Edit '+who);}else if(x<.65){steps.push(`click Delete in "${who}"`);want.push('Delete '+who);}
    else if(x<.8&&!style){const v=String(100+Math.floor(rnd()*900));steps.push(`Qty in "${who}" = ${v}`);want.push(`Qty ${who} ${v}`);}
    else if(x<.92&&!on[who]){on[who]=1;steps.push(`Active in "${who}" = on`);want.push(`Active ${who} true`);}else{const v='n'+Math.floor(rnd()*1e6);steps.push(`Note = ${v}`,'click Save');want.push('Note '+v,'Save');}}
  const r=await act({app:'file://'+path.join(dir,style+'.html'),steps:'open reload\n'+steps.join('\n'),timeout_ms:20000},P);sum.tasks++;
  const done=Number(r.head.steps.split('/')[0])-1,got=(await truthOf(style+'.html')).filter((e,i,l)=>e!==l[i-1]||!/^(Note|Qty|Active) /.test(e)),expect=want.slice(0,Math.max(0,done));sum.steps+=Math.max(0,done);
  if(r.head.state!=='done'){sum.stops++;sum.codes[r.head.code]=(sum.codes[r.head.code]??0)+1;}
  const left=[...got];for(const e of expect){const i=left.indexOf(e);if(i<0)sum.missing++;else left.splice(i,1);}
  // After a stop the step that failed may not have done anything.
  for(const e of left){if(want.includes(e))sum.twice++;else sum.wrong++;console.log('BAD',JSON.stringify({task:n,seed:seed0,extra:e,steps,got,head:r.head}));}
  if(expect.length&&JSON.stringify(got.slice(0,expect.length))!==JSON.stringify(expect)&&!left.length)console.log('ORDER',n,got,expect);
}
sum.msPerStep=Math.round((Date.now()-t0)/sum.steps);console.log(JSON.stringify(sum));server.stop();await server.done;await browser.close();fs.rmSync(dir,{recursive:true,force:true});process.exit(sum.wrong||sum.twice||sum.missing?1:0);
