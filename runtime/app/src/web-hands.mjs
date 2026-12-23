/**
 * The hands for web pages. They work inside the page itself (web/page.js), so a hidden window is as good as a visible one, nothing comes to the front,
 * and one question takes about a millisecond. This process lives in the browser's own Node and talks through a private Unix socket in the same
 * words as the Mac helper. It ends after ten quiet minutes and closes its pages; pages that the owner opened are never touched.
 */
import fs from 'node:fs';import net from 'node:net';import path from 'node:path';import {fileURLToPath} from 'node:url';import {setTimeout as sleep} from 'node:timers/promises';
const PAGE=fs.readFileSync(fileURLToPath(new URL('../web/page.js',import.meta.url)),'utf8').trim().replace(/;$/,'');
const fail=(code,message)=>Object.assign(new Error(message),{code}),DOC=1e7,YES=900001,NO=900002,ANSWER=900003,MAX_PAGES=7;                       // ego lite allows eight in one space; one stays free for a page that a click opens
const LOST=/find context|context was destroyed|find default execution|navigated or closed|contextId|uniqueContextId/i,GONE=/target closed|session closed|detached|no such target|target .*not found|page .*closed|connection closed|not attached/i;
const KEYS={return:['Enter','Enter',13,'\r'],enter:['Enter','Enter',13,'\r'],tab:['Tab','Tab',9],escape:['Escape','Escape',27],esc:['Escape','Escape',27],space:[' ','Space',32,' '],' ':[' ','Space',32,' '],delete:['Backspace','Backspace',8],backspace:['Backspace','Backspace',8],
  forwarddelete:['Delete','Delete',46],left:['ArrowLeft','ArrowLeft',37],up:['ArrowUp','ArrowUp',38],right:['ArrowRight','ArrowRight',39],down:['ArrowDown','ArrowDown',40],home:['Home','Home',36],end:['End','End',35],pageup:['PageUp','PageUp',33],pagedown:['PageDown','PageDown',34]};
const COMMANDS={a:'selectAll',c:'copy',v:'paste',x:'cut',z:'undo'};
export const hostOf=url=>{try{const u=new URL(url);return u.host.replace(/^www\./,'')||path.basename(u.pathname)||u.protocol;}catch{return 'page';}};
const bareUrl=u=>String(u??'').replace(/#.*$/,'').replace(/\/$/,'');

/** Runs in the page: a picture in a smaller size. */
async function smaller(data,width){
  const b=await createImageBitmap(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))])),k=Math.min(1,width/b.width),c=new OffscreenCanvas(Math.round(b.width*k),Math.round(b.height*k)),g=c.getContext('2d');
  g.imageSmoothingQuality='high';g.drawImage(b,0,0,c.width,c.height);const a=new Uint8Array(await (await c.convertToBlob({type:'image/jpeg',quality:.75})).arrayBuffer());let s='';for(let i=0;i<a.length;i+=32768)s+=String.fromCharCode(...a.subarray(i,i+32768));return btoa(s);
}
export class Tab{
  constructor(raw,name,who){Object.assign(this,{raw,name,who,world:null,next:1,docs:1,flight:new Map(),nav:0,dialog:null,popup:0,notes:[],used:Date.now(),owner:null,url:'',title:''});}
  async start(){
    this.frame=(await this.raw.cdp('Page.getFrameTree')).frameTree.frame.id;
    await this.raw.cdp('Page.enable');await this.raw.cdp('Network.enable',{maxTotalBufferSize:0,maxResourceBufferSize:0});
    await this.raw.cdp('Emulation.setFocusEmulationEnabled',{enabled:true}).catch(()=>{});return this;           // The page behaves as if its window were in front.
  }
  /** What the browser reported since the last time: pages on their way, requests, dialogs, new pages. */
  async pump(){
    for(const {method,params:p={}} of await this.raw.events()){
      if(method==='Network.requestWillBeSent'){if(p.type==='XHR'||p.type==='Fetch')this.flight.set(p.requestId,Date.now());}
      else if(method==='Network.loadingFinished'||method==='Network.loadingFailed')this.flight.delete(p.requestId);
      else if(method==='Page.frameNavigated'){if(!p.frame.parentId){this.frame=p.frame.id;this.world=null;this.docs++;this.nav=0;this.loader=p.frame.loaderId;this.flight.clear();}}
      else if(method==='Page.frameStartedNavigating'){if(p.frameId===this.frame&&!/sameDocument/i.test(p.navigationType??''))this.nav=Date.now();}
      else if(method==='Page.frameRequestedNavigation'){if(p.frameId===this.frame&&(p.disposition??'currentTab')==='currentTab')this.nav=Date.now();}
      else if(method==='Page.frameStoppedLoading'||method==='Page.navigatedWithinDocument'){if(p.frameId===this.frame)this.nav=0;}
      else if(method==='Page.javascriptDialogOpening')this.dialog={type:p.type,message:p.message,text:p.defaultPrompt??''};
      else if(method==='Page.javascriptDialogClosed')this.dialog=null;
      else if(method==='Page.windowOpen')this.popup=Date.now();
      else if(method==='Page.downloadWillBegin'||method==='Browser.downloadWillBegin'){this.nav=0;this.notes.push(`a download began: ${p.suggestedFilename}`);}
      else if(method==='Inspector.targetCrashed')this.world=null;
    }
  }
  async evaluate(expression,more={}){
    const p=this.raw.cdp('Runtime.evaluate',{expression,contextId:this.world,returnByValue:true,userGesture:true,...more});let open=true;p.then(()=>{open=false;},()=>{open=false;});
    // confirm() and alert() stop the page in the middle of a click. The answer to the click then comes only after the answer to the dialog.
    const watch=(async()=>{for(let ms=20;open;ms=Math.min(ms*1.5,200)){await sleep(ms);if(!open)break;await this.pump();if(this.dialog)return {dialog:true};}return new Promise(()=>{});})();
    let r;try{r=await Promise.race([p,watch]);}catch(e){if(/dialog/i.test(e.message)){await this.pump();if(this.dialog)return {dialog:true};}throw e;}
    if(r.dialog)return r;
    if(r.exceptionDetails)throw fail('PAGE_ERROR',r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result;
  }
  async enter(){
    if(this.world)return;const {executionContextId}=await this.raw.cdp('Page.createIsolatedWorld',{frameId:this.frame,worldName:'navish-commander'});this.world=executionContextId;
    const r=await this.evaluate(`(${PAGE})(${this.next})`);if(r.dialog)this.world=null;
  }
  /** One question to the page. A reading question is asked again when a new page came in between; an action never is. */
  async call(op,args={},{write=false}={}){
    for(let k=0;;k++)try{
      await this.enter();if(this.dialog)return {dialog:true};
      const r=await this.evaluate(`__nc(${JSON.stringify(op)},${JSON.stringify(args)})`);if(r.dialog)return {dialog:true,sure:false};
      if(!r.value)throw fail('PAGE_ERROR','the page gave no answer');if(!r.value.ok)throw fail(r.value.code,r.value.error);return r.value;
    }catch(e){
      if(e.code&&e.code!=='PAGE_ERROR')throw e;if(!LOST.test(e.message)&&!/__nc is not defined/.test(e.message))throw GONE.test(e.message)?fail('PAGE_CLOSED','the page was closed'):e;
      this.world=null;if(write){if(/find context/i.test(e.message))throw fail('STALE_REF','a new page came; look again');return {sure:false};}
      if(k>400)throw fail('PAGE_BUSY','the page keeps loading');await this.pump();await sleep(5);
    }
  }
  seqOf(s){return this.docs*DOC+s.seq;}
  /** Wait while the old page is only still there because the new one has not arrived. */
  async arrived(max=12000){
    for(const end=Date.now()+max;;){
      await this.pump();if(this.dialog)return;
      if(!this.nav){const s=await this.call('state');if(s.dialog)return;await this.pump();if(!this.nav&&!(s.leaving&&s.leaving<700)&&s.ready!=='loading')return s;}
      if(Date.now()>=end)return;await sleep(5);
    }
  }
  async tree(){
    await this.arrived();const d=this.dialog;
    if(d){const b=(i,n)=>({i,p:2,r:'AXButton',n}),leave=d.type==='beforeunload';return {seq:(this.docs+1)*DOC-1,url:this.url,title:this.title,windows:[{title:this.title}],nodes:[{i:1,p:0,r:'AXWebArea',n:this.title,u:this.url},{i:2,p:1,r:'AXDialog',n:d.message||'Leave this page? Changes may not be saved'},
      ...(d.type==='prompt'?[{i:ANSWER,p:2,r:'AXTextField',l:'answer',v:d.text}]:[]),b(YES,leave?'Leave':'OK'),...(d.type==='alert'?[]:[b(NO,leave?'Stay':'Cancel')])]};}
    const t=await this.call('tree');if(t.dialog)return this.tree();this.next=Math.max(this.next,t.next);this.url=t.url;this.title=t.title;t.seq=this.seqOf(t);t.page=this.name;return t;
  }
  async wait({since,quietMs=0,timeoutMs=1000}){
    const end=Date.now()+timeoutMs;for(let ms=3;;ms=Math.min(ms*1.4,30)){await this.pump();if(this.dialog)return {seq:0,changed:true};
      const s=await this.call('state');if(s.dialog)return {seq:0,changed:true};const seq=this.seqOf(s),changed=seq!==since;if(changed&&s.quiet>=quietMs||Date.now()>=end)return {seq,changed};await sleep(Math.min(ms,Math.max(1,end-Date.now())));}
  }
  /** After an action: wait for what it set off (a new page, its requests, its drawing), and not a moment longer. */
  async settle({since,last=false,max}){
    const start=Date.now(),acted=this.acted??start,hard=max??(last?400:200);let had=this.docs;
    for(;;){
      const now=Date.now()-start;await this.pump();if(this.dialog)return {dialog:true};
      if(this.popup)return {popup:true};
      if(this.nav&&now<12000){await sleep(4);continue;}
      const s=await this.call('state');if(s.dialog)return {dialog:true};
      if((s.leaving&&s.leaving<700||s.ready==='loading')&&now<12000){await sleep(4);continue;}
      const busy=[...this.flight.values()].some(t=>t>=acted-5),changed=this.docs!==had||this.seqOf(s)!==since;
      if(busy&&now<Math.max(1500,max??0)){await sleep(6);continue;}
      if(changed?s.quiet>=(last?45:30):now>=(last?160:80))break;if(now>=hard)break;await sleep(5);
    }
    return {ms:Date.now()-start};
  }
  async go(url){
    await this.pump();this.dialog&&await this.answer(true);this.acted=Date.now();const r=await this.raw.cdp('Page.navigate',{url});if(r.errorText&&r.errorText!=='net::ERR_ABORTED')throw fail('PAGE_NOT_LOADED',`${url}: ${r.errorText}`);
    if(r.isDownload)throw fail('IS_DOWNLOAD',`${url} is a file to download and not a page`);
    if(r.loaderId)for(const end=Date.now()+15000;this.loader!==r.loaderId&&Date.now()<end;){await this.pump();if(this.loader!==r.loaderId)await sleep(4);}
    this.nav=0;const s=await this.arrived();this.asked=url;if(s){const u=await this.evaluate('location.href+"\\n"+document.title');[this.url,this.title]=String(u.value).split('\n');}this.landed=this.url;
  }
  async answer(yes){const d=this.dialog;this.dialog=null;await this.raw.dialog(yes,d?.type==='prompt'&&yes?d.text:undefined);await sleep(5);await this.pump();return {};}
  async press(q){
    if(q.ref===YES||q.ref===NO){if(!this.dialog)throw fail('STALE_REF','the dialog is gone; look again');this.acted=Date.now();return this.answer(q.ref===YES);}
    if(this.dialog)throw fail('COVERED',`the page waits for an answer: "${this.dialog.message}"`);
    await this.pump();this.acted=Date.now();return this.call('press',q,{write:true});
  }
  async key({key,mods=[]}){
    const bit={alt:1,ctrl:2,cmd:4,shift:8},modifiers=mods.reduce((a,m)=>a|(bit[m]??0),0);await this.pump();this.acted=Date.now();
    if(mods.length===1&&mods[0]==='cmd'&&key==='r'){await this.raw.cdp('Page.reload');this.nav=Date.now();return {};}
    const k=KEYS[key]??(/^f\d{1,2}$/.test(key)?[key.toUpperCase(),key.toUpperCase(),111+Number(key.slice(1))]:[mods.includes('shift')?key.toUpperCase():key,/[a-z]/.test(key)?'Key'+key.toUpperCase():/\d/.test(key)?'Digit'+key:'',key.toUpperCase().charCodeAt(0),key]),
      text=mods.some(m=>m!=='shift')?undefined:k[3]&&(k[3].length===1&&mods.includes('shift')?k[3].toUpperCase():k[3]),base={modifiers,key:k[0],code:k[1],windowsVirtualKeyCode:k[2],nativeVirtualKeyCode:k[2]};
    const c=mods.includes('cmd')&&COMMANDS[key];
    await this.type_('Input.dispatchKeyEvent',{...base,type:text?'keyDown':'rawKeyDown',...(text?{text,unmodifiedText:text}:{}),...(c?{commands:[mods.includes('shift')&&key==='z'?'redo':c]}:{})});await this.type_('Input.dispatchKeyEvent',{...base,type:'keyUp'});return {};
  }
  /** Real input can open a dialog too, and then the browser answers only after it. */
  async type_(method,params){const p=this.raw.cdp(method,params);let open=true;p.then(()=>{open=false;},()=>{open=false;});await Promise.race([p.catch(e=>{if(!/dialog/i.test(e.message))throw e;}),(async()=>{while(open){await sleep(25);await this.pump();if(this.dialog)return;}})()]);}
  async text({text,soft=true}){await this.pump();this.acted=Date.now();for(const [k,l] of text.split('\n').entries()){if(k)await this.key({key:'return',mods:soft?['shift']:[]});if(l)await this.raw.cdp('Input.insertText',{text:l});}return {};}
  async mouse({kind,x,y,x2,y2,ref,told}){
    let drag=false;if(ref!==undefined){const p=await this.call('place',{ref,told});x=p.x;y=p.y;drag=p.draggable;}
    await this.pump();this.acted=Date.now();const at=(type,X,Y,more={})=>this.type_('Input.dispatchMouseEvent',{type,x:X,y:Y,...more}),b={button:'left',buttons:1,clickCount:1};
    if(kind==='drag'){await at('mouseMoved',x,y);await at('mousePressed',x,y,b);for(let k=1;k<=6;k++)await at('mouseMoved',x+(x2-x)*k/6,y+(y2-y)*k/6,{button:'left',buttons:1});await at('mouseReleased',x2,y2,{...b,buttons:0});return {drag};}
    await at('mouseMoved',x,y);if(kind==='move')return {};
    for(let n=1;n<=(kind==='double'?2:1);n++){const c={button:kind==='right'?'right':'left',buttons:kind==='right'?2:1,clickCount:n};await at('mousePressed',x,y,c);await at('mouseReleased',x,y,{...c,buttons:0});}return {};
  }
  async file({ref,told,files}){const {objectId}=await this.evaluate(`__nc("element",${JSON.stringify({ref,told})})`,{returnByValue:false});this.acted=Date.now();await this.raw.cdp('DOM.setFileInputFiles',{files,objectId});return this.call('read',{ref});}
  async shot({maxWidth=1200}){
    // On a hidden page the first picture after a change often never comes. Once that request is given up, the next one is answered at once.
    // A picture changes nothing, so it can be asked for again. It is taken whole and made smaller here: asked for a smaller one, the browser
    // gives an enlarged corner after a request that was given up.
    await this.enter();let data;for(let k=0;!data;k++)try{data=(await this.raw.cdp('Page.captureScreenshot',{format:'jpeg',quality:80},{timeout:[700,1500,3000,6000][k]})).data;}catch(e){if(k>2||!/timed? ?out/i.test(e.message))throw fail('NO_PICTURE','the browser gave no picture: '+e.message);}
    const small=await this.raw.cdp('Runtime.callFunctionOn',{functionDeclaration:String(smaller),executionContextId:this.world,arguments:[{value:data},{value:Number(maxWidth)}],returnByValue:true,awaitPromise:true}).then(r=>r.result?.value,()=>null);
    return {jpeg:small||data};
  }
}

/** All pages of all agents. */
export class Pages{
  constructor(browser){this.browser=browser;this.tabs=[];}
  async add(raw,name,who){let n=name,k=2;while(this.tabs.some(t=>t.name===n&&t.who===who))n=`${name} ${k++}`;const t=await new Tab(raw,n,who).start();this.tabs.push(t);return t;}
  drop(t){this.tabs=this.tabs.filter(x=>x!==t);}
  /** url: this address, in the page of its site. name: a page that is open. Neither: the page used last. */
  async pick({url,name,who='',fresh=false}){
    const mine=this.tabs.filter(t=>t.who===who).sort((a,b)=>b.used-a.used),all=[...mine,...this.tabs.filter(t=>t.who!==who).sort((a,b)=>b.used-a.used)],want=String(name??'').toLowerCase();
    if(!url){const t=want?all.find(t=>t.name.toLowerCase()===want)??all.find(t=>(t.name+' '+t.title+' '+t.url).toLowerCase().includes(want)):all[0];
      if(!t)throw fail('NO_PAGE',want?`no page "${name}" is open${all.length?`; open are: ${all.map(t=>t.name).join(', ')}`:''}`:'no page is open; give an address as app');return {tab:t,opened:false};}
    const n=name??hostOf(url);let t=mine.find(t=>t.name===n);
    if(t&&!fresh){await t.pump().catch(()=>{this.drop(t);t=null;});if(t&&(bareUrl(t.asked)===bareUrl(url)&&bareUrl(t.url)===bareUrl(t.landed)||bareUrl(t.url)===bareUrl(url)))return {tab:t,opened:false};}
    if(!t)t=await this.room(async()=>this.add(await this.browser.newTab(),n,who));
    return {tab:t,opened:true,url};
  }
  /** One new page after the other. If there are many, the page that nobody has used for the longest time closes; if all are in use, wait for one. */
  room(open){
    const turn=(this.line??Promise.resolve()).then(async()=>{
      for(const end=Date.now()+15000;this.tabs.length>=MAX_PAGES;){const old=this.tabs.filter(t=>!t.owner).sort((a,b)=>a.used-b.used)[0];if(old)await this.close(old);else if(Date.now()>=end)throw fail('TOO_MANY_PAGES',`${this.tabs.length} pages are in use at the moment; try again when one of them is free`);else await sleep(50);}
      return open();});
    this.line=turn.catch(()=>{});return turn;
  }
  async close(t){this.drop(t);await t.raw.close().catch(()=>{});}
}
const OPS=['tree','wait','settle','press','key','text','mouse','file','shot'],IN_PAGE=new Set(['told','set','hold','slide','read','options','choose','check','focused','place','drop','scroll','rows']),WRITES=new Set(['set','hold','slide','choose','check','drop']);
export function serve({socket,browser,idleMs=600000,max=8}){
  const pages=new Pages(browser);let last=Date.now(),open=0,end;const done=new Promise(ok=>{end=ok;});
  const free=c=>{for(const t of pages.tabs)if(t.owner===c){t.owner=null;t.used=Date.now();}};
  const lock=async(c,t,ms=6000)=>{for(const until=Date.now()+ms;t.owner&&t.owner!==c;){if(Date.now()>=until)throw fail('APP_BUSY',`another agent works in the page ${t.name}; give window a name of your own to get a page for yourself`);await sleep(20);}t.owner=c;};
  const handle=async(c,q)=>{
    if(q.op==='hello')return {version:1,pages:pages.tabs.map(t=>({name:t.name,url:t.url,title:t.title}))};
    if(q.op==='begin'||q.op==='closeMenu')return {};if(q.op==='idle')return {idle:99,front:0};if(q.op==='end'){free(c);return {};}
    if(q.op==='quit'){end();return {};}
    if(q.op==='page'){free(c);const {tab,opened,url}=await pages.pick(q);await lock(c,tab,q.timeoutMs);c.tab=tab;
      try{if(opened)await tab.go(url);else{await tab.pump();await tab.arrived();}}catch(e){if(GONE.test(e.message)||e.code==='PAGE_CLOSED'){pages.drop(tab);if(q.url){c.tab=null;return handle(c,q);}}throw e;}
      return {page:tab.name,url:tab.url,title:tab.title,opened};}
    let t=c.tab;if(!t)throw fail('NO_PAGE','name the page first');t.used=Date.now();
    if(q.op==='close'){c.tab=null;await pages.close(t);return {};}
    try{
      if(q.op==='go'){if(q.to==='back'||q.to==='forward'){const h=await t.raw.cdp('Page.getNavigationHistory'),e=h.entries[h.currentIndex+(q.to==='back'?-1:1)];if(!e)throw fail('NOT_FOUND',`there is no page to go ${q.to} to`);const d=t.docs;await t.raw.cdp('Page.navigateToHistoryEntry',{entryId:e.id});for(const until=Date.now()+3000;t.docs===d&&Date.now()<until;){await sleep(5);await t.pump();if((await t.evaluate('location.href').catch(()=>({}))).value===e.url)break;}await t.arrived();return {url:e.url};}
        if(q.to==='reload'){await t.raw.cdp('Page.reload');t.nav=Date.now();await t.arrived();return {url:t.url};}await t.go(q.url);return {url:t.url,title:t.title};}
      if(q.op==='settle'){
        const r=await t.settle(q);if(!r.popup)return {...r,notes:t.notes.splice(0)};
        t.popup=0;let raw=null;for(let k=0;k<100&&!raw;k++){raw=await browser.popup(t.raw);if(!raw)await sleep(20);}if(!raw)return {};
        const n=await pages.add(raw,'new page',t.who);n.opener=t;n.owner=c;t.owner=null;c.tab=n;await n.arrived();const u=await n.evaluate('location.href+"\\n"+document.title').catch(()=>({value:''}));[n.url,n.title]=String(u.value??'').split('\n');n.landed=n.url;
        const name=hostOf(n.url);let m=name,k=2;while(pages.tabs.some(x=>x!==n&&x.name===m&&x.who===n.who))m=`${name} ${k++}`;n.name=m;return {page:n.name,notes:[`it opened a new page, "${n.title||n.url}" (web ${n.name}); the work goes on there`]};
      }
      if(q.op==='set'&&q.ref===ANSWER&&t.dialog){t.dialog.text=String(q.value);return {now:t.dialog.text};}
      if(OPS.includes(q.op))return await t[q.op](q);
      if(IN_PAGE.has(q.op)){const {op,id,...a}=q;if(WRITES.has(op)){await t.pump();t.acted=Date.now();}const r=await t.call(op,a,{write:WRITES.has(op)});return r;}
      throw fail('UNKNOWN','unknown operation '+q.op);
    }catch(e){
      if(e.code==='PAGE_CLOSED'||GONE.test(e.message)){pages.drop(t);const o=t.opener;if(o&&pages.tabs.includes(o)){c.tab=o;o.owner=c;if(q.op==='tree'||q.op==='wait'||q.op==='settle')return handle(c,q);}throw fail('PAGE_CLOSED','the page was closed');}
      throw e;
    }
  };
  const server=net.createServer(s=>{
    const c={tab:null};open++;let rest='',line=Promise.resolve();s.setEncoding('utf8');
    s.on('data',d=>{rest+=d;let i;while((i=rest.indexOf('\n'))>=0){const text=rest.slice(0,i);rest=rest.slice(i+1);line=line.then(async()=>{last=Date.now();let q={};try{q=JSON.parse(text);const r=await handle(c,q);if(!s.destroyed)s.write(JSON.stringify({ok:true,...r,id:q.id})+'\n');}catch(e){if(!s.destroyed)s.write(JSON.stringify({ok:false,id:q.id,code:e.code??'FAILED',error:e.message})+'\n');}});}});
    let closed=false;const gone=()=>{if(closed)return;closed=true;open--;last=Date.now();line.then(()=>free(c));};s.on('close',gone);s.on('error',gone);
  });
  const timer=setInterval(()=>{if(!open&&Date.now()-last>idleMs)end();},Math.min(5000,idleMs));
  const listen=async()=>{for(let k=0;;k++)try{await new Promise((ok,no)=>{server.once('error',no);server.listen(socket,()=>{server.off('error',no);ok();});});fs.chmodSync(socket,0o600);return true;}catch(e){
    if(e.code!=='EADDRINUSE'||k)return false;
    const alive=await new Promise(ok=>{const s=net.connect(socket);s.once('connect',()=>{s.destroy();ok(true);});s.once('error',()=>ok(false));});if(alive)return false;fs.rmSync(socket,{force:true});}};
  return {ready:listen(),done:done.then(async()=>{clearInterval(timer);server.close();fs.rmSync(socket,{force:true});for(const t of pages.tabs)await t.raw.close().catch(()=>{});await browser.close?.().catch(()=>{});}),stop:()=>end(),pages};
}

/** Ego lite: a browser made for people and agents together, with the owner's sign-ins. All pages live in one space of their own, behind whatever the owner does. */
export function ego({createTaskSpace,useTaskSpace,listTaskSpaces},{name='Commander',socket}={}){
  let task=null,known=new Set();const note=socket?socket+'.space':null;
  const wrap=page=>({page,cdp:(m,p={},o)=>page.cdp(m,p,o),events:async()=>await page.events()??[],dialog:(yes,text)=>yes?page.acceptDialog(text):page.dismissDialog(),close:()=>page.close()});
  const space=async()=>{
    // What a crashed helper left behind is closed. Each helper writes the name of its space next to its socket; a space of a living one, perhaps of another version, stays.
    if(note)try{
      const dir=path.dirname(socket),live=new Set();
      const alive=file=>new Promise(ok=>{const c=net.connect(file);c.once('connect',()=>{c.destroy();ok(true);});c.once('error',()=>ok(false));});let unknown=false;
      for(const f of fs.readdirSync(dir).filter(f=>/^web-.*\.sock$/.test(f))){const file=path.join(dir,f);if(file===socket||!await alive(file))continue;try{live.add(fs.readFileSync(file+'.space','utf8'));}catch{unknown=true;/* 1.10.0-rc.1 wrote no name */}}
      if(!unknown)for(const s of await listTaskSpaces())if(String(s.name??'').startsWith(name+' ')&&!live.has(s.name)&&s.ownership==='agent')await useTaskSpace(s.name).then(t=>t.finish({keep:[]})).catch(()=>{});
    }catch{/* cleaning up can wait */}
    const own=`${name} ${new Date().toISOString().slice(5,23).replace('T',' ')}`;if(note)fs.writeFileSync(note,own,{mode:0o600});return createTaskSpace(own);
  };
  return {
    async newTab(){let p;if(!task){task=await space();p=task.page('p1');}else p=await task.newPage();known.add(p.label);return wrap(p);},
    async popup(){for(const t of await task.tabs())if(t.label&&!known.has(t.label)){known.add(t.label);return wrap(task.page(t.label));}return null;},
    async close(){if(note)fs.rmSync(note,{force:true});if(task)await task.finish({keep:[]});},
  };
}
/** Entry point inside ego lite's Node. */
export async function main(api,{socket,idleMs}){const s=serve({socket,browser:ego(api,{socket}),idleMs});if(!await s.ready)return false;await s.done;return true;}
