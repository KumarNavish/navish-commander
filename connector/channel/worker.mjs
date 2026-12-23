import {DurableObject} from 'cloudflare:workers';
import shipped from '../catalog.json';
import build from '../build.json';
import {createHandler} from '../handler.mjs';
import {decodeChannelMessage} from '../channel-codec.mjs';

const ID=/^[a-f0-9]{64}$/,CALL=/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const PUBLIC_PATHS=new Set(['/mcp','/.well-known/oauth-protected-resource','/.well-known/oauth-authorization-server','/oauth/register','/oauth/authorize','/oauth/wait','/oauth/token']);
const MAX_DO_INFLIGHT=24;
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
export default {
  async fetch(req,env){
    const path=new URL(req.url).pathname;
    if(path==='/health'&&req.method==='GET')return env.CHANNEL.get(env.CHANNEL.idFromName('owner'),{locationHint:'weur'}).fetch(req);
    if(PUBLIC_PATHS.has(path)){
      if(!env.CONNECTOR_ORIGIN||!env.CONNECTOR_SECRET)return json({error:'CONNECTOR_NOT_CONFIGURED'},503);
      // OAuth, SDK parsing and durable execution run inside the Durable Object.
      // The outer free-plan Worker only routes; it does not need paid CPU limits.
      return env.CHANNEL.get(env.CHANNEL.idFromName('owner'),{locationHint:'weur'}).fetch(req);
    }
    if(path==='/agent'&&req.method==='GET'&&req.headers.get('upgrade')?.toLowerCase()==='websocket'){
      const protocols=(req.headers.get('sec-websocket-protocol')??'').split(',').map(s=>s.trim());
      if(!protocols.includes('navish-agent')||!await authenticated(protocols.find(p=>p.startsWith('token.'))?.slice(6),env.AGENT_TOKEN))return json({error:'UNAUTHORIZED'},401);
    }else{
      if(!await authenticated(req.headers.get('authorization')?.replace(/^Bearer /,''),env.SERVER_TOKEN))return json({error:'UNAUTHORIZED'},401);
      if(req.method!=='POST'||!['/invoke','/receipt','/status','/catalog','/approve','/approval'].includes(path))return json({error:'NOT_FOUND'},404);
    }
    return env.CHANNEL.get(env.CHANNEL.idFromName('owner'),{locationHint:'weur'}).fetch(req);
  }
};

export class CommanderChannel extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);this.waiters=new Map();
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, job TEXT NOT NULL, response TEXT, created INTEGER NOT NULL)');
    ctx.storage.sql.exec('CREATE INDEX IF NOT EXISTS pending_jobs ON jobs(created) WHERE response IS NULL');
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS auth_records (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    this.authStore={
      get:async key=>{const row=ctx.storage.sql.exec('SELECT value FROM auth_records WHERE key=?',key).toArray()[0];return row?JSON.parse(row.value):null;},
      setJSON:async(key,value,options={})=>{
        const sql=options.onlyIfNew?'INSERT OR IGNORE INTO auth_records(key,value) VALUES(?,?) RETURNING key':'INSERT INTO auth_records(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value RETURNING key';
        return {modified:ctx.storage.sql.exec(sql,key,JSON.stringify(value)).toArray().length>0};
      }
    };
  }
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
  get question(){const row=this.ctx.storage.sql.exec("SELECT value FROM auth_records WHERE key='question'").toArray()[0];return row?JSON.parse(row.value):null;}
  set question(q){this.ctx.storage.sql.exec("INSERT INTO auth_records(key,value) VALUES('question',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",JSON.stringify(q));}
  /** The tools of the installed Commander, as the Mac reported them last. */
  get catalog(){if(!this.live){const row=this.ctx.storage.sql.exec("SELECT value FROM auth_records WHERE key='catalog'").toArray()[0];this.live=row?JSON.parse(row.value):shipped;this.tools=new Map(this.live.tools.map(t=>[t.name,t]));}return this.live;}
  tool(name){this.catalog;return this.tools.get(name);}
  /** Replies of finished reads have a random ID and protect nothing. Actions keep their record, so they never run twice. */
  forgetOldReads(){
    const now=Date.now();if(now-(this.swept??0)<3600000)return;this.swept=now;
    try{this.ctx.storage.sql.exec("DELETE FROM jobs WHERE id IN (SELECT id FROM jobs WHERE response IS NOT NULL AND created<? AND json_extract(job,'$.mutating')=0 LIMIT 5000)",now-86400000);}catch{/* the next hour tries again */}
  }
  row(id){return this.ctx.storage.sql.exec('SELECT * FROM jobs WHERE id=?',id).toArray()[0];}
  agent(){return this.ctx.getWebSockets('agent').find(ws=>{const a=ws.deserializeAttachment();return a?.ready&&Date.now()-a.seen<150000;});}
  receipt(id){
    const row=this.row(id);if(row?.response)return JSON.parse(row.response);
    return result({state:row?'queued':'unknown',operationId:id,callId:row?JSON.parse(row.job).args.callId??null:null,retrySafe:false});
  }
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
    let inflightMutating=0;
    if(reservedReads>0&&a.inflight.length){
      const inPlaceholders=a.inflight.map(()=>'?').join(',');
      const activeRows=this.ctx.storage.sql.exec('SELECT job FROM jobs WHERE id IN ('+inPlaceholders+')',...a.inflight).toArray();
      for(const r of activeRows){if(JSON.parse(r.job).mutating)inflightMutating++;}
    }
    const exclusion=a.inflight.length?' AND id NOT IN ('+a.inflight.map(()=>'?').join(',')+')':'';
    const fetchLimit=Math.min(slots+16,40);
    const rows=this.ctx.storage.sql.exec('SELECT id,job FROM jobs WHERE response IS NULL'+exclusion+' ORDER BY created LIMIT ?',...a.inflight,fetchLimit).toArray();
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
      a.inflight.push(id);dirty=true;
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
        const response=await this.fetch(new Request('https://channel.internal/invoke',{method:'POST',body:JSON.stringify(job),...(signal?{signal}:{})}));
        if(!response.ok)throw Error('CHANNEL_RESPONSE_NOT_OBSERVED');return response.json();
      }}});
  }
  async fetch(req){
    const path=new URL(req.url).pathname;
    if(path==='/health')return json({service:'navish-commander-channel',version:this.catalog.version,tools:this.catalog.tools.length,connector:build});
    if(PUBLIC_PATHS.has(path))return this.getPublicHandler()(req);
    if(path==='/agent'){
      for(const old of this.ctx.getWebSockets('agent')){const a=old.deserializeAttachment();old.serializeAttachment({...a,ready:false});old.close(1000,'Reconnected');}
      const [client,server]=Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server,['agent']);server.serializeAttachment({ready:false,seen:Date.now(),address:req.headers.get('cf-connecting-ip')??'',maxInflight:LEGACY_INFLIGHT,inflight:[]});
      return new Response(null,{status:101,webSocket:client,headers:{'sec-websocket-protocol':'navish-agent'}});
    }
    try{
      const b=await body(req);
      if(path==='/status')return json({online:!!this.agent(),pending:this.ctx.storage.sql.exec('SELECT count(*) AS n FROM jobs WHERE response IS NULL').one().n,connector:build});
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
        this.ctx.storage.sql.exec('INSERT INTO jobs(id,fingerprint,job,created) VALUES(?,?,?,?)',b.id,b.fingerprint,JSON.stringify(b),Date.now());
      }
      await this.ctx.storage.sync();
      let timer,resolve;
      const pending=new Promise(r=>resolve=r);
      const releaseWait=()=>resolve();
      const set=this.waiters.get(b.id)??new Set();set.add(resolve);this.waiters.set(b.id,set);
      req.signal.addEventListener('abort',releaseWait,{once:true});
      try{
        // Check again after the storage await: an earlier execution can finish.
        row=this.row(b.id);if(row.response)return json(JSON.parse(row.response));
        await this.dispatch();
        if(req.signal.aborted)releaseWait();
        timer=setTimeout(releaseWait,25000);
        return json((await pending)??this.receipt(b.id));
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
        const c=checkedCatalog(b.catalog);await this.authStore.setJSON('catalog',c);this.live=null;ws.send(JSON.stringify({type:'catalog',version:c.version,tools:c.tools.length}));return;
      }
      if(b.type!=='result'||!ID.test(b.id??''))throw Error('INVALID_MESSAGE');
      const row=this.row(b.id);
      if(!row||row.fingerprint!==b.fingerprint||!Array.isArray(b.response?.content))throw Error('INVALID_RESULT');
      if(!row.response)this.ctx.storage.sql.exec('UPDATE jobs SET response=? WHERE id=? AND response IS NULL',JSON.stringify(b.response),b.id);
      await this.ctx.storage.sync();
      const response=JSON.parse(this.row(b.id).response);
      this.notify(b.id,response);
      const latest=ws.deserializeAttachment();latest.inflight=latest.inflight.filter(id=>id!==b.id);ws.serializeAttachment(latest);
      ws.send(JSON.stringify({type:'ack',id:b.id}));await this.dispatch();
    }catch{ws.close(1008,'Invalid or unacknowledged channel message');}
  }
  webSocketClose(ws){const a=ws.deserializeAttachment();ws.serializeAttachment({...a,ready:false});ws.close(1000,'Disconnected');}
  webSocketError(ws){this.webSocketClose(ws);ws.close(1011,'Reconnect to reconcile');}
}
