import {DurableObject} from 'cloudflare:workers';
import shipped from '../catalog.json';
import build from '../build.json';
import {createHandler} from '../handler.mjs';
import {decodeChannelMessage} from '../channel-codec.mjs';

const ID=/^[a-f0-9]{64}$/,CALL=/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const PUBLIC_PATHS=new Set(['/mcp','/.well-known/oauth-protected-resource','/.well-known/oauth-authorization-server','/oauth/register','/oauth/authorize','/oauth/wait','/oauth/token']);
const MAX_DO_INFLIGHT=64;
// What a connection remembers about a delivered call has to be short: whether it may change something, and the start of its ID.
const mark=(id,mutating)=>(mutating?'w':'r')+id.slice(0,16),marks=(a,id)=>a.inflight.some(m=>m.slice(1)===id.slice(0,16));
const PATIENCE_MS=55000; // the front door ends every request after 60 seconds
// Cloudflare's free plan allows 5 million rows read and 100,000 written a day, and then stops the whole relay until midnight UTC.
const DAY=86400000,READ_BUDGET=4000000,WRITE_BUDGET=80000;
const LEGACY_INFLIGHT=4;
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
const sha=async x=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(x))),v=>v.toString(16).padStart(2,'0')).join('');
const result=(v,isError=false)=>({content:[{type:'text',text:JSON.stringify(v)}],structuredContent:v,isError});
const json=(v,status=200)=>Response.json(v,{status,headers:{'cache-control':'no-store'}});
async function authenticated(given,token){
  if(!token||token.length<40||typeof given!=='string'||given.length>200)return false;
  const a=await sha(given),b=await sha(token);let diff=0;
  for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}
async function body(req){
  const reader=req.body?.getReader();if(!reader)return {};
  let size=0;const parts=[];
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
    if(size>262144){await reader.cancel();throw Error('BODY_TOO_LARGE');}parts.push(value);}}
  finally{reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const p of parts){bytes.set(p,offset);offset+=p.length;}
  return JSON.parse(new TextDecoder().decode(bytes));
}
/** Only the paired computer can send a tool list. It still has to look like one. */
export function checkedCatalog(c){
  if(!c||typeof c.version!=='string'||c.version.length>64||!Array.isArray(c.tools)||!c.tools.length||c.tools.length>200)throw Error('INVALID_CATALOG');
  for(const t of c.tools)if(!/^commander_[a-z_]{1,60}$/.test(t?.name??'')||t.inputSchema?.type!=='object'||typeof (t.description??'')!=='string')throw Error('INVALID_CATALOG');
  return {version:c.version,...(typeof c.instructions==='string'&&c.instructions?{instructions:c.instructions.slice(0,4000)}:{}),tools:c.tools};
}
/** Cloudflare can refuse to start the relay at all, for example after a daily limit. Say so, and the clients take the other way. */
async function relay(env,req){
  try{return await env.CHANNEL.get(env.CHANNEL.idFromName('owner'),{locationHint:'weur'}).fetch(req);}
  catch(e){return json({error:'RELAY_NOT_STARTED',reason:String(e?.message??e).slice(0,160)},503);}
}
export default {
  async fetch(req,env){
    const path=new URL(req.url).pathname;
    if(path==='/health'&&req.method==='GET')return relay(env,req);
    if(PUBLIC_PATHS.has(path)){
      if(!env.CONNECTOR_ORIGIN||!env.CONNECTOR_SECRET)return json({error:'CONNECTOR_NOT_CONFIGURED'},503);
      // OAuth, SDK parsing and durable execution run inside the Durable Object.
      // The outer free-plan Worker only routes; it does not need paid CPU limits.
      return relay(env,req);
    }
    if(path==='/agent'&&req.method==='GET'&&req.headers.get('upgrade')?.toLowerCase()==='websocket'){
      const protocols=(req.headers.get('sec-websocket-protocol')??'').split(',').map(s=>s.trim());
      if(!protocols.includes('navish-agent')||!await authenticated(protocols.find(p=>p.startsWith('token.'))?.slice(6),env.AGENT_TOKEN))return json({error:'UNAUTHORIZED'},401);
    }else{
      if(!await authenticated(req.headers.get('authorization')?.replace(/^Bearer /,''),env.SERVER_TOKEN))return json({error:'UNAUTHORIZED'},401);
      if(req.method!=='POST'||!['/invoke','/receipt','/status','/catalog','/approve','/approval'].includes(path))return json({error:'NOT_FOUND'},404);
    }
    return relay(env,req);
  }
};

export class CommanderChannel extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);this.waiters=new Map();this.memory=new Map();this.spent={day:0,read:0,written:0,saved:0};
    this.recount(this.ctx.getWebSockets('agent').map(ws=>ws.deserializeAttachment()?.spent)); // before the first use of the database, which writes the count there again
    this.db(sql=>{
      sql.exec('CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, job TEXT NOT NULL, response TEXT, created INTEGER NOT NULL)');
      sql.exec('CREATE INDEX IF NOT EXISTS pending_jobs ON jobs(created) WHERE response IS NULL');
      sql.exec('CREATE TABLE IF NOT EXISTS auth_records (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    });
    this.recount([this.record('spent')]);
    this.authStore={
      get:async key=>{const row=ctx.storage.sql.exec('SELECT value FROM auth_records WHERE key=?',key).toArray()[0];return row?JSON.parse(row.value):null;},
      setJSON:async(key,value,options={})=>{
        const sql=options.onlyIfNew?'INSERT OR IGNORE INTO auth_records(key,value) VALUES(?,?) RETURNING key':'INSERT INTO auth_records(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value RETURNING key';
        return {modified:ctx.storage.sql.exec(sql,key,JSON.stringify(value)).toArray().length>0};
      }
    };
  }
  /**
   * Everything the relay does with its database. It counts the rows, and stops using the database before Cloudflare stops the relay; it
   * also goes on when the database refuses or is full. From then on the relay works from memory. That is safe: the journal on the
   * computer, not this database, keeps an action from running twice.
   */
  db(work,refused){
    if(this.storage!=='ok')return refused;
    const used=[],day=Math.floor(Date.now()/DAY);
    try{return work({exec:(...a)=>{const c=this.ctx.storage.sql.exec(...a);used.push(c);return c;}});}
    catch(e){
      this.paused=/exceed|limit/i.test(e?.message)?'daily-limit':/full/i.test(e?.message)?'full':'refused';this.pausedUntil=Date.now()+60000;
      console.error(JSON.stringify({event:'database-refused',code:String(e?.message??e).slice(0,160)}));return refused;
    }finally{
      if(this.spent.day!==day)this.spent={day,read:0,written:0,saved:0};
      const s=this.spent;for(const c of used){s.read+=c.rowsRead;s.written+=c.rowsWritten;}
      // Cloudflare puts this object away after ten quiet seconds. What is attached to the connection stays, and costs no row.
      if(used.length)for(const ws of this.ctx.getWebSockets('agent'))try{ws.serializeAttachment({...ws.deserializeAttachment(),spent:s});}catch{}
      const sum=s.read/50+s.written;if(sum-s.saved>=500||this.overBudget){s.saved=sum;try{this.ctx.storage.sql.exec("INSERT INTO auth_records(key,value) VALUES('spent',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",JSON.stringify(s));}catch{}}
    }
  }
  /** After a new start: the highest count of today that is known. */
  recount(known){
    for(const s of known)if(s?.day===Math.floor(Date.now()/DAY)&&(this.spent.day!==s.day||s.read+s.written*50>this.spent.read+this.spent.written*50))this.spent={...s};
  }
  get overBudget(){return this.spent.day===Math.floor(Date.now()/DAY)&&(this.spent.read>READ_BUDGET||this.spent.written>WRITE_BUDGET);}
  get storage(){return this.overBudget?'daily-limit':Date.now()<(this.pausedUntil??0)?this.paused:'ok';}
  /**
   * Asks the owner on their computer whether a program may connect. One question at a time; it is over after a minute.
   * After a no nobody can ask for ten minutes, so a stranger cannot tire the owner out.
   */
  ask({code,client,address}){
    const now=Date.now(),last=this.question;
    // The same network as the computer is a good sign, another one a warning. Between IPv4 and IPv6 nothing can be said.
    const net=x=>x.includes(':')?x.split(':').slice(0,4).join(':'):x,near=(x,y)=>!x||!y||x.includes(':')!==y.includes(':')?'':net(x)===net(y)?'yes':'no';
    if(last?.state==='denied'&&now-last.done<600000)return {state:'paused'};
    if(last?.state==='waiting'&&now-last.at<65000)return {state:'busy'};
    const ws=this.agent(),a=ws?.deserializeAttachment();if(!ws)return {state:'offline'};if(!a.asks)return {state:'old'};
    const id=crypto.randomUUID();this.question={id,state:'waiting',at:now};
    try{ws.send(JSON.stringify({type:'approve',id,code:String(code).slice(0,8),client:String(client).slice(0,80),near:near(String(address??''),a.address??'')}));}catch{this.question=null;return {state:'offline'};}
    return {state:'waiting',id};
  }
  approval(id){const q=this.question;if(!q||q.id!==id)return {state:'unknown'};return {state:q.state==='waiting'&&Date.now()-q.at>65000?'unanswered':q.state};}
  // On the disk, because this object can be put away between two questions, and a no has to last.
  record(key){const row=this.db(sql=>sql.exec('SELECT value FROM auth_records WHERE key=?',key).toArray()[0]);return row?JSON.parse(row.value):null;}
  setRecord(key,value){this.db(sql=>sql.exec('INSERT INTO auth_records(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,JSON.stringify(value)));}
  get question(){return this.asked===undefined?this.record('question'):this.asked;}
  set question(q){this.asked=q;this.setRecord('question',q);}
  /** The tools of the installed Commander, as the Mac reported them last. */
  get catalog(){return this.live??(this.catalog=this.record('catalog')??shipped);}
  set catalog(c){this.live=c;this.tools=new Map(c.tools.map(t=>[t.name,t]));}
  tool(name){this.catalog;return this.tools.get(name);}
  /** Once a day, because this looks at every record, and the free plan counts each one. Actions keep their record. */
  forgetOldReads(){
    const now=Date.now();if(now-(this.swept??=this.record('swept')??0)<86400000)return;
    this.swept=now;this.setRecord('swept',now);
    this.db(sql=>sql.exec("DELETE FROM jobs WHERE id IN (SELECT id FROM jobs WHERE response IS NOT NULL AND created<? AND json_extract(job,'$.mutating')=0 LIMIT 5000)",now-86400000));
  }
  row(id){
    const kept=this.memory.get(id);if(kept)return kept;
    const row=this.db(sql=>sql.exec('SELECT * FROM jobs WHERE id=?',id).toArray()[0]);return row&&{...row,stored:true};
  }
  store(row){row.stored||=this.db(sql=>{sql.exec('INSERT OR IGNORE INTO jobs(id,fingerprint,job,created) VALUES(?,?,?,?)',row.id,row.fingerprint,row.job,row.created);return true;},false);}
  /**
   * What is not finished is always in memory. An action is in the database as well before it leaves; a read may run again and gets there
   * only if its reply takes long.
   */
  admit(b){
    const row={id:b.id,fingerprint:b.fingerprint,job:JSON.stringify(b),response:null,created:Date.now()};
    if(b.mutating)this.store(row);
    // Of what is finished, only the newest replies stay, up to 8 MB: this object has 128.
    let size=0;for(const r of [...this.memory.values()].filter(r=>r.response).reverse()){size+=r.response.length+r.job.length;if(size>8e6)this.memory.delete(r.id);}
    this.memory.set(b.id,row);
  }
  finish(row,response){
    if(row.response)return;
    row.response=JSON.stringify(response);
    const saved=row.stored&&this.db(sql=>{sql.exec('UPDATE jobs SET response=? WHERE id=? AND response IS NULL',row.response,row.id);return true;},false);
    if(saved)this.memory.delete(row.id);else this.memory.set(row.id,row);
  }
  agent(){return this.ctx.getWebSockets('agent').find(ws=>{const a=ws.deserializeAttachment();return a?.ready&&Date.now()-a.seen<150000;});}
  receipt(id){
    const row=this.row(id);if(row?.response)return JSON.parse(row.response);
    // Without its database the relay cannot say that there was nothing.
    if(!row&&this.storage!=='ok')return result({state:'uncertain',code:'RELAY_RECORDS_PAUSED',operationId:id,callId:null,retrySafe:false,message:'Send the same call again with the same callId. The computer then gives the original reply, and nothing runs twice.'},true);
    return result({state:row?'queued':'unknown',...(row?{online:!!this.agent()}:{}),operationId:id,callId:row?JSON.parse(row.job).args?.callId??null:null,retrySafe:false});
  }
  async synced(){try{await this.ctx.storage.sync();}catch{/* the database refuses; what is in memory goes on */}}
  notify(id,response){for(const resolve of this.waiters.get(id)??[])resolve(response);this.waiters.delete(id);}
  async dispatch(){
    const ws=this.agent();if(!ws)return;
    const a=ws.deserializeAttachment();
    const cap=Number.isInteger(a.maxInflight)?Math.min(Math.max(1,a.maxInflight),MAX_DO_INFLIGHT):LEGACY_INFLIGHT;
    const slots=cap-a.inflight.length;
    if(slots<=0)return;
    // Reserve up to 4 fast-read slots when capacity >= 8 so read-only calls
    // never stall behind a burst of slow mutations.
    const reservedReads=cap>=8?Math.min(4,Math.floor(cap/4)):0;
    const maxMutating=cap-reservedReads;
    let inflightMutating=a.inflight.filter(m=>m[0]==='w').length;
    const exclusion=a.inflight.length?' AND substr(id,1,16) NOT IN ('+a.inflight.map(()=>'?').join(',')+')':'';
    const fetchLimit=Math.min(slots+16,40);
    const stored=this.db(sql=>sql.exec('SELECT id,job,created FROM jobs WHERE response IS NULL'+exclusion+' ORDER BY created LIMIT ?',...a.inflight.map(m=>m.slice(1)),fetchLimit).toArray(),[]).filter(r=>!this.memory.has(r.id));
    const rows=[...stored,...[...this.memory.values()].filter(r=>!r.response&&!marks(a,r.id))].sort((x,y)=>x.created-y.created).slice(0,fetchLimit);
    if(!rows.length)return;
    const reads=[],writes=[];
    for(const row of rows){
      const job=JSON.parse(row.job);
      (job.mutating?writes:reads).push({id:row.id,job});
    }
    const selected=[];
    // Prioritize read-only jobs first, then fill up to maxMutating with writes.
    for(const item of reads){
      if(selected.length>=slots)break;
      selected.push(item);
    }
    for(const item of writes){
      if(selected.length>=slots||inflightMutating>=maxMutating)break;
      selected.push(item);
      inflightMutating++;
    }
    let dirty=false;
    for(const {id,job} of selected){
      // Expiry is decided by the local journal: a previously executed request
      // can have a retained result even after its initial dispatch deadline.
      a.inflight.push(mark(id,job.mutating));dirty=true;
      try{ws.send(JSON.stringify({type:'job',job}));}
      catch{a.ready=false;break;}
    }
    if(dirty)ws.serializeAttachment(a);
  }
  getPublicHandler(){
    return this.publicHandler??=createHandler({origin:this.env.CONNECTOR_ORIGIN,secret:this.env.CONNECTOR_SECRET,
      agentToken:this.env.AGENT_TOKEN,approvals:{ask:async q=>this.ask(q),state:async id=>this.approval(id)},store:this.authStore,catalog:()=>this.catalog,buildInfo:build,
      extraRedirects:this.env.CONNECTOR_OAUTH_REDIRECT_URIS,
      queueOverride:{receipt:async id=>this.receipt(id),invoke:async(name,args,signal)=>{
        const tool=this.tool(name);if(!tool)throw Error('UNKNOWN_TOOL');
        const mutating=tool.annotations?.readOnlyHint!==true;
        if(mutating&&!CALL.test(args.callId??''))throw Error('STABLE_CALL_ID_REQUIRED');
        const id=await sha(mutating?'mutation:'+args.callId:crypto.randomUUID()),now=Date.now();
        const job={id,name,args,mutating,fingerprint:await sha(canonical({name,args})),createdAt:now,expiresAt:now+600000};
        for(;;){
          const response=await this.fetch(new Request('https://channel.internal/invoke',{method:'POST',body:JSON.stringify({...job,wait:Math.max(500,now+PATIENCE_MS-Date.now())}),...(signal?{signal}:{})}));
          if(!response.ok)throw Error('CHANNEL_RESPONSE_NOT_OBSERVED');
          const r=await response.json(),v=r.structuredContent;if(v?.state!=='queued'||!v.online||signal?.aborted||Date.now()-now>PATIENCE_MS-500)return r;
        }
      }}});
  }
  async fetch(req){
    const path=new URL(req.url).pathname;
    if(path==='/health')return json({service:'navish-commander-channel',version:this.catalog.version,tools:this.catalog.tools.length,storage:this.storage,connector:build});
    if(PUBLIC_PATHS.has(path))return this.getPublicHandler()(req);
    if(path==='/agent'){
      for(const old of this.ctx.getWebSockets('agent')){const a=old.deserializeAttachment();old.serializeAttachment({...a,ready:false});old.close(1000,'Reconnected');}
      const [client,server]=Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server,['agent']);server.serializeAttachment({ready:false,seen:Date.now(),address:req.headers.get('cf-connecting-ip')??'',maxInflight:LEGACY_INFLIGHT,inflight:[],spent:this.spent});
      return new Response(null,{status:101,webSocket:client,headers:{'sec-websocket-protocol':'navish-agent'}});
    }
    try{
      const b=await body(req);
      if(path==='/status')return json({online:!!this.agent(),pending:this.db(sql=>sql.exec('SELECT count(*) AS n FROM jobs WHERE response IS NULL').one().n,0)+[...this.memory.values()].filter(r=>!r.response).length,storage:this.storage,rowsToday:{read:this.spent.read,written:this.spent.written},connector:build});
      if(path==='/catalog')return json(this.catalog);
      if(path==='/approve')return json(this.ask(b));
      if(path==='/approval')return json(this.approval(b.id));
      if(path==='/receipt'){if(!ID.test(b.id??''))return json({error:'INVALID_OPERATION_ID'},400);return json(this.receipt(b.id));}
      const tool=this.tool(b.name),mutating=tool?.annotations?.readOnlyHint!==true;
      if(!tool||!ID.test(b.id??'')||!b.args||b.mutating!==mutating||!Number.isSafeInteger(b.expiresAt)||!Number.isSafeInteger(b.createdAt)||
        b.fingerprint!==await sha(canonical({name:b.name,args:b.args}))||
        (mutating&&(!CALL.test(b.args.callId??'')||b.id!==await sha('mutation:'+b.args.callId))))return json({error:'INVALID_JOB'},400);
      // No await between the first lookup and immutable intent admission.
      // Durable Object input/output gates commit before any network dispatch.
      let row=this.row(b.id);
      if(row&&row.fingerprint!==b.fingerprint)return json(result({state:'failed',code:'CALL_ID_CONFLICT',dispatched:false,retrySafe:false},true));
      if(row?.response)return json(JSON.parse(row.response));
      if(!row){
        if(!this.agent())return json(result({state:'blocked',code:'MAC_AGENT_OFFLINE',dispatched:false,retrySafe:false},true));
        if(b.expiresAt<Date.now()||b.expiresAt>Date.now()+660000||b.createdAt>Date.now()+60000)return json({error:'INVALID_EXPIRY'},400);
        this.forgetOldReads();
        this.admit(b);
      }
      if(mutating)await this.synced();
      let timer,resolve;
      const pending=new Promise(r=>resolve=r);
      const releaseWait=()=>resolve();
      const set=this.waiters.get(b.id)??new Set();set.add(resolve);this.waiters.set(b.id,set);
      req.signal.addEventListener('abort',releaseWait,{once:true});
      try{
        // Check again after the storage await: an earlier execution can finish.
        row=this.row(b.id);if(row?.response)return json(JSON.parse(row.response));
        await this.dispatch();
        if(req.signal.aborted)releaseWait();
        timer=setTimeout(releaseWait,Number.isFinite(b.wait)?Math.min(Math.max(100,b.wait),25000):25000);
        const reply=await pending;if(reply)return json(reply);
        // It takes longer. The caller asks again later, and this object may be put away until then.
        row=this.memory.get(b.id);if(row&&!row.response)this.store(row);
        return json(this.receipt(b.id));
      }finally{
        clearTimeout(timer);req.signal.removeEventListener('abort',releaseWait);
        set.delete(resolve);if(!set.size&&this.waiters.get(b.id)===set)this.waiters.delete(b.id);
      }
    }catch{return json({error:'CHANNEL_REQUEST_NOT_OBSERVED'},503);}
  }
  async webSocketMessage(ws,message){
    try{
      const b=await decodeChannelMessage(message),a=ws.deserializeAttachment();
      if(b.type==='ready'){
        a.ready=true;a.seen=Date.now();a.asks=b.asks===true;a.build=build.sourceSha256;
        a.maxInflight=Number.isInteger(b.maxInflight)?Math.min(Math.max(1,b.maxInflight),MAX_DO_INFLIGHT):LEGACY_INFLIGHT;
        ws.serializeAttachment(a);ws.send(JSON.stringify({type:'ready',maxInflight:a.maxInflight,takesCatalog:true}));await this.dispatch();return;
      }
      if(!a.ready)throw Error('STALE_CONNECTION');
      a.seen=Date.now();ws.serializeAttachment(a);
      // After a publishing the old connection lives on and knows nothing of what is new. A quiet one starts again.
      if(b.type==='ping'&&a.build!==build.sourceSha256&&!a.inflight.length){ws.close(1000,'New version');return;}
      if(b.type==='ping'){ws.send(JSON.stringify({type:'pong'}));await this.dispatch();return;}
      if(b.type==='approval'){const q=this.question;if(q&&q.id===b.id&&q.state==='waiting'&&Date.now()-q.at<75000)this.question={...q,state:b.answer==='allowed'?'allowed':b.answer==='denied'?'denied':'unanswered',done:Date.now()};return;}
      if(b.type==='catalog'){
        const c=checkedCatalog(b.catalog);this.catalog=c;this.setRecord('catalog',c);ws.send(JSON.stringify({type:'catalog',version:c.version,tools:c.tools.length}));return;
      }
      if(b.type!=='result'||!ID.test(b.id??''))throw Error('INVALID_MESSAGE');
      // A record that was only in memory can be gone by now. The reply is still good for the next question.
      const row=this.row(b.id)??{id:b.id,fingerprint:b.fingerprint,job:'{}',response:null,created:Date.now()};
      if(row.fingerprint!==b.fingerprint||!Array.isArray(b.response?.content))throw Error('INVALID_RESULT');
      this.finish(row,b.response);await this.synced();
      const response=JSON.parse(row.response);
      this.notify(b.id,response);
      const latest=ws.deserializeAttachment();latest.inflight=latest.inflight.filter(m=>m.slice(1)!==b.id.slice(0,16));ws.serializeAttachment(latest);
      ws.send(JSON.stringify({type:'ack',id:b.id}));await this.dispatch();
    }catch{ws.close(1008,'Invalid or unacknowledged channel message');}
  }
  webSocketClose(ws){const a=ws.deserializeAttachment();ws.serializeAttachment({...a,ready:false});ws.close(1000,'Disconnected');}
  webSocketError(ws){this.webSocketClose(ws);ws.close(1011,'Reconnect to reconcile');}
}
