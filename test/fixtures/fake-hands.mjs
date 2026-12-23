/** Stands in for the native Mac helper: a small app made of plain objects, served over the same socket protocol. */
import net from 'node:net';
export function fakeHands(socket,{slow=0}={}){
  const calls=[],state={name:'',mail:'',country:'Choose',news:false,status:'Ready',sheet:false,menu:false,sent:0,deleted:0,idle:99,front:1,extra:[],seq:1,failSet:false,far:false,row:null,drawn:0};
  const bump=()=>{state.seq++;for(const w of [...waits])w();},waits=new Set();
  const nodes=()=>{
    const N=[],add=(i,p,r,o={})=>{N.push({i,p,r,...o});return i;};
    add(1,0,'AXWindow',{n:'Practice',f:[0,0,800,600]});
    add(2,1,'AXStaticText',{v:'Name',f:[20,20,60,20]});add(3,1,'AXTextField',{v:state.name,f:[100,20,200,20]});
    add(4,1,'AXStaticText',{v:'Email:',f:[20,50,60,20]});add(5,1,'AXTextField',{v:state.mail,f:[100,50,200,20]});
    add(6,1,'AXStaticText',{v:'Password',f:[20,80,60,20]});add(7,1,'AXTextField',{s:'AXSecureTextField',v:'(hidden)',f:[100,80,200,20]});
    add(8,1,'AXStaticText',{v:'Country',f:[20,110,60,20]});add(9,1,'AXPopUpButton',{v:state.country,f:[100,110,200,20]});
    if(state.menu)['Choose','France','Germany'].forEach((t,k)=>add(50+k,9,'AXMenuItem',{n:t,f:[100,130+20*k,200,20]}));
    add(10,1,'AXCheckBox',{n:'Send me news',v:state.news?'1':'0',f:[100,140,200,20]});
    add(11,1,'AXButton',{n:'Save',f:[100,170,80,20]});add(12,1,'AXButton',{n:'Delete account',f:[200,170,80,20]});add(13,1,'AXButton',{n:'Load report',f:[300,170,80,20]});
    add(14,1,'AXStaticText',{v:state.status,f:[20,200,300,20]});
    const t=add(20,1,'AXTable',{rows:3,f:[400,20,300,200]});[1,2,3].forEach(k=>{const r=add(20+k*4,t,'AXRow',{f:[400,20*k,300,20],se:state.row===20+k*4});add(r+1,r,'AXStaticText',{v:'Person '+k,f:[400,20*k,80,20]});add(r+2,r,'AXStaticText',{v:'Basel',f:[500,20*k,80,20]});add(r+3,r,'AXButton',{n:'Edit',f:[600,20*k,40,20]});});
    if(state.sheet){const s=add(40,1,'AXSheet',{f:[200,100,300,100]});add(41,s,'AXStaticText',{v:'Save this profile?',f:[210,110,200,20]});add(42,s,'AXButton',{n:'Keep',f:[210,140,60,20]});add(43,s,'AXButton',{n:'Cancel',f:[280,140,60,20]});}
    for(const e of state.extra)add(...e);return N;
  };
  const press=r=>{
    if(r===10)state.news=!state.news;else if(r===9){state.menu=true;}else if(r>=50&&r<=52){state.country=['Choose','France','Germany'][r-50];state.menu=false;}
    else if(r===11)setTimeout(()=>{state.sheet=true;bump();},60);else if(r===12)state.deleted++;else if(r===13){state.status='Loading…';setTimeout(()=>{state.status='Report ready: 42 rows';bump();},400);}
    else if(r===42||r===43){state.sheet=false;state.status=r===42?'Profile saved':'Not saved';}else if([27,31,35].includes(r))state.status='Editing Person '+(r-23)/4;else if(r===99)return {ok:false,code:'NOT_SUPPORTED',error:'press'};
    bump();return {sure:true};
  };
  const handle=async(q,me)=>{
    calls.push(q);if(slow)await new Promise(r=>setTimeout(r,slow));
    if(state.stopped&&['press','set','insert'].includes(q.op))return {ok:false,code:'STOPPED_BY_OWNER',error:'the owner pressed Stop'};
    switch(q.op){
      case 'apps':return {idle:state.idle,apps:[...(state.twice?[{pid:9,name:'Practice',bundle:'io.practice',front:false,hidden:false,access:'full'}]:[]),{pid:7,name:'Practice',bundle:'io.practice',front:false,hidden:false,access:'full'},{pid:8,name:'Terminal',bundle:'com.apple.Terminal',front:true,hidden:false,access:'look'}]};
      case 'begin':if(q.pid===8)return {ok:false,code:'APP_LOOK_ONLY',error:'Terminal can be read but not operated by agents'};if(q.pid&&state.lock&&state.lock!==me)return {ok:false,code:'APP_BUSY',error:'another agent is using this app'};if(q.pid)state.lock=me;return {ask:state.ask};
      case 'end':if(state.lock===me)state.lock=null;return {};
      case 'tree':return {pid:q.pid,windows:[{title:'Practice',minimized:false}],nodes:nodes().concat(q.visible===false?[{i:90,p:20,r:'AXRow',f:[400,900,300,20]},{i:91,p:90,r:'AXStaticText',v:'Person 90',f:[400,900,80,20]}]:[]),truncated:false,ms:1,seq:state.seq};
      case 'wait':{const end=Date.now()+q.timeoutMs;while(state.seq<=q.since&&Date.now()<end)await new Promise(r=>{const t=setTimeout(done,Math.max(1,end-Date.now()));function done(){clearTimeout(t);waits.delete(done);r();}waits.add(done);});return {seq:state.seq,changed:state.seq>q.since};}
      case 'press':return q.action==='AXScrollToVisible'?{ok:false,code:'NOT_SUPPORTED',error:'scroll'}:press(q.ref);
      case 'set':if(q.ref===7){if(state.hideSecrets)return {ok:false,code:'PASSWORD_FIELD',error:'password'};state.secret=q.value;bump();return {sure:true,now:'•'.repeat(q.value.length)};}if(q.attr==='AXSelected'){state.row=q.ref;bump();return {sure:true};}if(state.failSet&&q.ref===3)return {ok:false,code:'NOT_SUPPORTED',error:'value'};if(q.ref===3)state.name=q.value;else state.mail=q.value;bump();return {sure:true,now:q.value};
      case 'insert':if(q.ref===3)state.name=q.all?q.text:state.name+q.text;else state.mail=q.all?q.text:state.mail+q.text;bump();return {sure:true,now:q.ref===3?state.name:state.mail};
      case 'focus':return {now:true};case 'link':return q.ref===40?(q.attr==='AXDefaultButton'?{ref:42,name:'Keep'}:{ref:43,name:'Cancel'}):{};
      case 'openMenu':return {};case 'closeMenu':state.menu=false;return {};case 'focused':return state.focused??{};case 'actions':return {actions:['AXPress']};case 'told':return {};case 'approve':state.asked=q;return {answer:state.answer??'away'};case 'rows':return {head:['Person','City'],rows:Array.from({length:state.rows??3},(_,k)=>['Person '+(k+1),'Basel']),cut:false};case 'read':return q.ref===3?{text:state.name,length:state.name.length}:q.ref===5?{text:state.mail,length:state.mail.length}:{text:'full text',length:9};case 'idle':return {idle:state.idle,front:state.front};
      case 'activate':state.front=q.pid;return {front:true};
      case 'mouse':state.drawn++;state.last=q;bump();return {};case 'key':case 'text':state.last=q;return {};
      case 'menu':state.status='Exported as PDF';bump();return {sure:true};
      case 'shortcut':return q.char==='n'?{title:'New Note',sure:true}:q.char==='w'?{title:'Delete Note'}:{ok:false,code:'NOT_SUPPORTED',error:'none'};
      case 'ocr':return {texts:[{t:'Rotate shape',f:[420,300,120,20]}]};case 'shot':return {jpeg:Buffer.from('x').toString('base64')};
      default:return {ok:false,code:'BAD_REQUEST',error:q.op};
    }
  };
  let n=0;const server=net.createServer(s=>{const me=++n;let rest='';s.setEncoding('utf8');s.on('error',()=>{});s.on('close',()=>{if(state.lock===me)state.lock=null;});
    s.on('data',async d=>{rest+=d;let i;while((i=rest.indexOf('\n'))>=0){const q=JSON.parse(rest.slice(0,i));rest=rest.slice(i+1);const r=await handle(q,me);if(!s.destroyed)s.write(JSON.stringify({ok:true,...r,id:q.id})+'\n');}});});
  return new Promise(ok=>server.listen(socket,()=>ok({state,calls,bump,close:()=>new Promise(r=>{server.close(r);server.closeAllConnections?.();})})));
}
