/**
 * An unruly app for the step engine, with a witness. Same socket protocol as the Mac helper.
 * Tables re-sort under the hand while the row elements stay (recycled cells), pages re-render with new elements, dialogs jump in, answers come late.
 * Every effect is written down with what was really hit at that moment, so a test can tell a wrong click from a right one.
 */
import net from 'node:net';
export function rng(seed){let a=seed>>>0;const r=()=>{a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};r.int=(a,b)=>a+Math.floor(r()*(b-a+1));r.pick=l=>l[r.int(0,l.length-1)];r.chance=p=>r()<p;return r;}
export const FIELDS=['Name','Email','City','Phone','Company'],BOXES=['Newsletter','Express','Gift wrap'],CHOICES={Country:['Austria','France','Germany','Italy','Switzerland'],Size:['Small','Medium','Large']},BUTTONS=['Refresh','Preview','Calculate','Load report','Next page'];
/** verify: the helper compares an element with what the last look saw before it acts, as hands.swift does. */
export function randomApp(socket,seed,{chaos=1,verify=true}={}){
  const r=rng(seed),log=[],waits=new Set();let next=1,seq=1,open=null,modal=null,status='Ready',alive=true,lock=null;const timers=new Set();
  const later=(f,ms)=>{const t=setTimeout(()=>{timers.delete(t);if(alive)f();},ms);timers.add(t);};
  const bump=()=>{seq++;for(const w of [...waits])w();},note=(what,on,value)=>log.push({what,on,...(value===undefined?{}:{value})});
  const ids={},id=k=>ids[k]??=next++,values={},boxes={},choices={};for(const f of FIELDS)values[f]='';for(const b of BOXES)boxes[b]=false;for(const c in CHOICES)choices[c]=CHOICES[c][0];
  let people=Array.from({length:r.int(4,9)},(_,k)=>`Person ${k+1}`),selected=null;const slots=people.length,print={},gone=new Set();
  const nodes=()=>{const N=[],add=(k,p,role,o={})=>{const i=id(k);N.push({i,p,r:role,key:k,...o});return i;},w=add('win',0,'AXWindow',{n:'Unruly',f:[0,0,900,700]});
    FIELDS.forEach((f,k)=>{add('l'+f,w,'AXStaticText',{v:f,f:[20,20+30*k,70,20]});add('f'+f,w,'AXTextField',{v:values[f],f:[100,20+30*k,200,20]});});
    BOXES.forEach((b,k)=>add('b'+b,w,'AXCheckBox',{n:b,v:boxes[b]?'1':'0',f:[20,200+25*k,120,20]}));
    Object.keys(CHOICES).forEach((c,k)=>{add('t'+c,w,'AXStaticText',{v:c,f:[320,20+30*k,60,20]});const i=add('c'+c,w,'AXPopUpButton',{v:choices[c],f:[400,20+30*k,120,20]});if(open===c)CHOICES[c].forEach((o,j)=>add('o'+c+o,i,'AXMenuItem',{n:o,f:[400,50+20*j,120,20]}));});
    BUTTONS.forEach((b,k)=>add('p'+b,w,'AXButton',{n:b,f:[20+110*k,300,100,24]}));add('status',w,'AXStaticText',{v:status,f:[20,340,400,20]});
    const t=add('table',w,'AXTable',{f:[550,20,300,280]});for(let s=0;s<slots;s++){const p=people[s];if(!p)continue;const y=20+28*s,row=add('row'+s,t,'AXRow',{f:[550,y,300,26],se:selected===p});add('rt'+s,row,'AXStaticText',{v:p,f:[550,y,100,20]});add('re'+s,row,'AXButton',{n:'Edit',f:[700,y,50,20]});add('rd'+s,row,'AXButton',{n:'Open',f:[760,y,50,20]});}
    if(modal){const s=add('m'+modal.k,w,'AXSheet',{f:[200,200,300,120]});add('mt'+modal.k,s,'AXStaticText',{v:modal.text,f:[210,210,250,20]});modal.buttons.forEach((b,k)=>add('mb'+modal.k+b,s,'AXButton',{n:b,f:[210+80*k,260,70,24]}));}
    return N;};
  const keyOf=ref=>Object.keys(ids).find(k=>ids[k]===ref);
  // What an element shows right now, including the row around it: the helper compares this with the last look.
  const shows=k=>/^r[etd]\d+$|^row\d+$/.test(k)?people[Number(/\d+$/.exec(k)[0])]:k;
  const rerender=()=>{const some=Object.keys(ids).filter(k=>r.chance(0.5)&&k!=='win');for(const k of some){gone.add(ids[k]);delete ids[k];}};
  const disturb=()=>{const d=r();if(d<.45){for(let i=people.length-1;i>0;i--){const j=r.int(0,i);[people[i],people[j]]=[people[j],people[i]];}}else if(d<.7)rerender();else if(d<.8)status='Synced '+r.int(1,99);else if(d<.9&&!modal&&!open)modal={k:'x'+seq,text:'A new version is ready',buttons:['Later','Install'],own:true};bump();};
  if(chaos)for(let t=0;t<9000;){t+=r.int(20,Math.round(900/chaos));later(disturb,t);}
  const effect=(f)=>r.chance(.4)?later(()=>{f();bump();},r.int(20,700)):(f(),bump());
  const press=k=>{
    if(k[0]==='b'){const b=k.slice(1);boxes[b]=!boxes[b];note('box',b,boxes[b]);bump();}
    else if(k[0]==='c'){open=k.slice(1);later(()=>{if(open===k.slice(1)){open=null;bump();}},3000);bump();}
    else if(k[0]==='o'){const c=Object.keys(CHOICES).find(c=>k.startsWith('o'+c)),v=k.slice(1+c.length);choices[c]=v;open=null;note('choice',c,v);bump();}
    else if(k[0]==='p'){const b=k.slice(1);note('press',b);effect(()=>{status=b+' done';});}
    else if(/^re\d/.test(k)||/^rd\d/.test(k)){const p=shows(k),v=k[1]==='e'?'Edit':'Open';note('row button',v+' '+p);effect(()=>{status=(v==='Edit'?'Editing ':'Opened ')+p;});}
    else if(k.startsWith('mb')){note(modal?.own?'intruder':'dialog',k.slice(2+modal.k.length));modal=null;bump();}
    else return {ok:false,code:'NOT_SUPPORTED',error:'press'};
    return {sure:!r.chance(.1)};
  };
  const handle=async(q,me)=>{
    await new Promise(ok=>setTimeout(ok,r.int(0,12)));
    const target=()=>{const k=keyOf(q.ref);if(!k||gone.has(q.ref)||!nodes().some(n=>n.i===q.ref))return {ok:false,code:'STALE_REF',error:'the element is gone; look again'};if(verify&&print[q.ref]!==undefined&&print[q.ref]!==shows(k))return {ok:false,code:'STALE_REF',error:'the element shows something else now; look again'};return k;};
    switch(q.op){
      case 'apps':return {idle:99,apps:[{pid:7,name:'Unruly',bundle:'io.unruly',front:false,hidden:false,access:'full'}]};
      case 'begin':if(lock&&lock!==me)return {ok:false,code:'APP_BUSY',error:'busy'};lock=me;return {};case 'end':if(lock===me)lock=null;return {};
      case 'tree':{let N=nodes();if(q.root){const keep=new Set([q.root]);N=N.filter(n=>keep.has(n.i)||keep.has(n.p)&&keep.add(n.i));}for(const n of N)print[n.i]=shows(n.key);return {pid:7,windows:[{title:'Unruly'}],nodes:N.map(({key,...n})=>n),truncated:false,seq};}
      case 'wait':{const end=Date.now()+q.timeoutMs;while(seq<=q.since&&Date.now()<end)await new Promise(ok=>{const t=setTimeout(done,Math.max(1,end-Date.now()));function done(){clearTimeout(t);waits.delete(done);ok();}waits.add(done);});return {seq,changed:seq>q.since};}
      case 'press':{if(q.action&&q.action!=='AXPress')return {ok:false,code:'NOT_SUPPORTED',error:q.action};const k=target();return typeof k==='string'?press(k):k;}
      case 'set':{const k=target();if(typeof k!=='string')return k;if(q.attr==='AXSelected'&&k.startsWith('row')){selected=shows(k);note('row',selected);effect(()=>{status='Selected '+selected;});return {sure:true};}
        if(k[0]!=='f')return {ok:false,code:'NOT_SUPPORTED',error:'value'};if(r.chance(.05)){return {ok:false,code:'NOT_SUPPORTED',error:'value'};}values[k.slice(1)]=q.value;note('field',k.slice(1),q.value);bump();return {sure:true,now:q.value};}
      case 'insert':{const k=target();if(typeof k!=='string')return k;const f=k.slice(1);values[f]=q.all?q.text:values[f]+q.text;note('field',f,values[f]);bump();return {sure:true,now:values[f]};}
      case 'read':{const k=keyOf(q.ref);return k?.[0]==='f'?{text:values[k.slice(1)],length:1}:{text:'',length:0};}
      case 'actions':return {actions:['AXPress']};case 'focus':return {now:true};case 'idle':return {idle:99,front:1};case 'activate':return {front:true};case 'openMenu':return {};case 'closeMenu':open=null;return {};case 'ocr':return {texts:[]};case 'focused':case 'link':return {};
      default:return {ok:false,code:'BAD_REQUEST',error:q.op};
    }
  };
  let n=0;const server=net.createServer(s=>{const me=++n;let rest='';s.setEncoding('utf8');s.on('error',()=>{});s.on('close',()=>{if(lock===me)lock=null;});
    s.on('data',async d=>{rest+=d;let i;while((i=rest.indexOf('\n'))>=0){const q=JSON.parse(rest.slice(0,i));rest=rest.slice(i+1);const a=await handle(q,me);if(!s.destroyed)s.write(JSON.stringify({ok:true,...a,id:q.id})+'\n');}});});
  return new Promise(ok=>server.listen(socket,()=>ok({log,people:()=>people,close:()=>new Promise(res=>{alive=false;for(const t of timers)clearTimeout(t);server.close(res);server.closeAllConnections?.();})})));
}
/** A random task and the effects it must have, one entry per step (null: no effect of its own). */
export function randomTask(seed,people){
  const r=rng(seed^0x9e3779b9),steps=[],want=[],add=(s,w=null)=>{steps.push(s);want.push(w);},state={};
  for(let k=r.int(3,9);k>0;k--){const d=r();
    if(d<.25){const f=r.pick(FIELDS),v='v'+r.int(1,999);add({do:'set',on:f,to:v},{what:'field',on:f,value:v});}
    else if(d<.35){const b=r.pick(BOXES),v=!(state[b]??false);state[b]=v;add({do:'set',on:b,to:v},{what:'box',on:b,value:v});}
    else if(d<.45){const c=r.pick(Object.keys(CHOICES)),v=r.pick(CHOICES[c].filter(x=>x!==(state[c]??CHOICES[c][0])));state[c]=v;add({do:'set',on:c,to:v},{what:'choice',on:c,value:v});}
    else if(d<.75){const p=r.pick(people),v=r.pick(['Edit','Open']);add({do:'click',on:v,in:p},{what:'row button',on:`${v} ${p}`});if(r.chance(.6))add({do:'wait',on:`${v==='Edit'?'Editing':'Opened'} ${p}`,timeout_ms:4000,optional:true});}
    else if(d<.85){const p=r.pick(people);add({do:'click',on:`row ${p}`},{what:'row',on:p});}
    else{const b=r.pick(BUTTONS);add({do:'click',on:b},{what:'press',on:b});}}
  return {steps,want};
}
/** Compares the witness with the task. */
export function judge(log,want,r){
  const real=log.filter(e=>e.what!=='intruder'),done=Number(r.head.steps.split('/')[0]),must=want.slice(0,done).filter(Boolean),may=want[done]??null,same=(a,b)=>a.what===b.what&&a.on===b.on&&a.value===b.value,out={wrong:0,double:0,missing:0,stopped:r.head.state==='done'?0:1,intruder:log.filter(e=>e.what==='intruder').length};
  let k=0,hit=0;for(const e of real){const at=must.findIndex((m,x)=>x>=k&&same(e,m));if(at>=0){k=at+1;hit++;}else if(k>0&&same(e,must[k-1]))out.double++;else if(may&&same(e,may)&&!out.may)out.may=1;else out.wrong++;}
  out.missing=must.length-hit;delete out.may;return out;
}
