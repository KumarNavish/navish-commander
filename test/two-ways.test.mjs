/** When the relay on Cloudflare does not run, cloud chats and the computer meet at the front door on Netlify, and nothing runs twice. */
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import http from 'node:http';
import {spawn} from 'node:child_process';import {pathToFileURL} from 'node:url';import {WebSocketServer} from 'ws';
import {createHandler} from '../connector/handler.mjs';import {createAuth,sha} from '../connector/auth.mjs';import {createChannelClient} from '../connector/channel-client.mjs';
import {createQueue,canonical,toolResult} from '../connector/queue.mjs';import {createPoll} from '../connector/poll-handler.mjs';import {decodeChannelMessage} from '../connector/channel-codec.mjs';
const catalog=JSON.parse(fs.readFileSync(new URL('../connector/catalog.json',import.meta.url))),delay=ms=>new Promise(r=>setTimeout(r,ms));
class Store{
  data=new Map();async get(k){return structuredClone(this.data.get(k)??null);}async delete(k){this.data.delete(k);}
  async setJSON(k,v,o={}){if(o.onlyIfNew&&this.data.has(k))return {modified:false};this.data.set(k,structuredClone(v));return {modified:true};}
  async list({prefix}){return {blobs:[...this.data.keys()].filter(k=>k.startsWith(prefix)).map(key=>({key}))};}
}
const until=async(f,what,ms=30000)=>{for(const end=Date.now()+ms;Date.now()<end;await delay(50))if(await f())return;throw Error('did not happen: '+what);};

test('without Cloudflare the calls of cloud chats go through the front door, and come back to the relay later',{timeout:90000},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'navish-ways-')),origin='https://front.example',channel='https://channel.example';
  const secret=crypto.randomBytes(32).toString('hex'),agentToken=crypto.randomBytes(32).toString('hex'),store=new Store(),health={until:0};
  let cloudflare=false,sockets=[],got=[],ready=0,polls=0;
  // The two hosted sides, in this process. "cloudflare" switches the relay on and off.
  const server=http.createServer(async(q,r)=>{
    const chunks=[];for await(const c of q)chunks.push(c);const u=origin+q.url,req=new Request(u,{method:q.method,headers:q.headers,...(chunks.length?{body:Buffer.concat(chunks)}:{})});
    let res;if(q.headers['x-side']==='channel')res=Response.json({error:'RELAY_NOT_STARTED',reason:'Exceeded allowed rows read in Durable Objects free tier.'},{status:503});
    else if(q.url.startsWith('/agent/poll')){polls++;res=await createPoll({agentToken,store,waitMs:400})(req);}else res=await front(req);
    r.writeHead(res.status,Object.fromEntries(res.headers));r.end(Buffer.from(await res.arrayBuffer()));
  });
  const wss=new WebSocketServer({noServer:true,handleProtocols:()=>'navish-agent'});
  server.on('upgrade',(q,s,h)=>{if(!cloudflare){s.end('HTTP/1.1 500 Internal Server Error\r\n\r\n');return;}
    wss.handleUpgrade(q,s,h,ws=>{sockets.push(ws);ws.on('message',async(m,bin)=>{const v=await decodeChannelMessage(bin?new Uint8Array(m):m.toString());if(v.type==='ready'){ready++;ws.send('{"type":"ready"}');}if(v.type==='result'){got.push(v);ws.send(JSON.stringify({type:'ack',id:v.id}));}});});});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const local='http://127.0.0.1:'+server.address().port;let asked=0;
  const client=()=>createChannelClient({origin:channel,token:'s'.repeat(64),catalog,health,legacyReceipt:createQueue({store,catalog}).receipt,standby:createQueue({store,catalog,waitMs:20000}),
    fetchImpl:(u,i)=>{asked++;return fetch(u.replace(channel,local),{...i,headers:{...i.headers,'x-side':'channel'}});}});
  const front=createHandler({origin,secret,agentToken,store,catalog,queueOverride:{invoke:(...a)=>client().invoke(...a),receipt:id=>client().receipt(id)},approvals:{ask:q=>client().ask(q)}});
  // The real agent, whose addresses lead to this process.
  fs.writeFileSync(root+'/net.mjs',`const f=globalThis.fetch,W=globalThis.WebSocket,l=process.env.TEST_LOCAL;globalThis.fetch=(u,i)=>f(String(u).replace('https://front.example',l),i);globalThis.WebSocket=class extends W{constructor(u,p){super(u.replace('wss://channel.example',l.replace('http','ws')),p);}};`);
  fs.writeFileSync(root+'/agent.json',JSON.stringify({origin,channelOrigin:channel,agentToken,stateDir:root+'/journal',server:path.resolve('src/server.mjs')}));
  const agent=spawn(process.execPath,['--import',pathToFileURL(root+'/net.mjs').href,path.resolve('connector/agent.mjs'),root+'/agent.json'],{stdio:['ignore','ignore','pipe'],env:{...process.env,TEST_LOCAL:local,NAVISH_CONFIG_DIR:root+'/c',NAVISH_STATE_DIR:root+'/s',NAVISH_DATA_DIR:root+'/d'}});
  let log='';agent.stderr.on('data',b=>{log+=b;});
  t.after(async()=>{agent.kill('SIGTERM');await Promise.race([new Promise(r=>agent.once('close',r)),delay(6000)]);for(const s of sockets)s.terminate();server.closeAllConnections();server.close();fs.rmSync(root,{recursive:true,force:true});});
  const a=createAuth({origin,secret,agentToken,store}),c=a.register({redirect_uris:['https://claude.ai/api/mcp/auth_callback'],token_endpoint_auth_method:'none'}),verifier=crypto.randomBytes(40).toString('base64url');
  const params={client_id:c.client_id,redirect_uri:c.redirect_uris[0],response_type:'code',resource:origin+'/mcp',scope:'commander',state:'x',code_challenge_method:'S256',code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url')};
  const context=a.authorize(params),{access_token}=await a.token({grant_type:'authorization_code',resource:params.resource,client_id:c.client_id,redirect_uri:params.redirect_uri,code:new URL(a.consent(context)).searchParams.get('code'),code_verifier:verifier});
  const call=async(name,args)=>{const r=await front(new Request(origin+'/mcp',{method:'POST',headers:{authorization:'Bearer '+access_token,'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}));return (await r.json()).result;};
  const file=root+'/effect',add=callId=>({device:'local',callId,path:file,content:callId+'\n',mode:'append'}),lines=()=>fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n'):[];

  // Until the computer is there, nobody claims that something ran.
  assert.equal((await call('commander_write_file',add('early'))).structuredContent.state,'uncertain');
  await until(()=>/"standby-ready"/.test(log),'standby\n'+log);
  assert.ok(!(await call('commander_ping',{device:'local'})).isError);
  assert.ok(!(await call('commander_write_file',add('one'))).isError);assert.deepEqual(lines(),['one']);
  const again=await call('commander_write_file',add('one'));assert.ok(!again.isError,JSON.stringify(again));assert.deepEqual(lines(),['one'],'a repeated call gives the same reply');
  assert.ok(!(await call('commander_connector_receipt',{callId:'one'})).isError);
  assert.equal((await call('commander_connector_receipt',{callId:'never'})).structuredContent.code,'RELAY_RECORDS_PAUSED');
  const many=await Promise.all(Array.from({length:12},(_,i)=>call('commander_write_file',add('many-'+i))));assert.ok(many.every(r=>!r.isError),JSON.stringify(many.find(r=>r.isError)));assert.equal(new Set(lines()).size,13);assert.equal(lines().length,13);
  assert.ok(asked<6,'a broken relay is not asked for every call: '+asked);
  assert.match(await (await front(new Request(origin+'/oauth/authorize',{method:'POST',headers:{origin},body:new URLSearchParams({context})}))).text(),/relay on Cloudflare does not run/);

  // Many chats that wait must not hide a new call, and waiting must not turn into a storm of questions.
  const wait=i=>({device:'local',callId:'wait-'+i,command:'sleep 6; echo over',wait_ms:20000}),from=Date.now();polls=0;
  const waiting=Promise.all(Array.from({length:30},(_,i)=>call('commander_start_process',wait(i))));await delay(2500);
  const quick=Date.now();assert.ok(!(await call('commander_ping',{device:'local'})).isError);assert.ok(Date.now()-quick<2500,'a new call gets through: '+(Date.now()-quick));
  const all=await waiting;assert.ok(all.every(r=>/over/.test(r.content[0].text)),JSON.stringify(all.find(r=>!/over/.test(r.content[0].text))));assert.ok(Date.now()-from<20000,String(Date.now()-from));assert.ok(polls<70,'polls: '+polls);

  // The relay comes back. The same call now arrives over both ways at the same moment.
  cloudflare=true;await until(()=>ready,'channel again\n'+log,70000);
  const args=add('both'),job={id:sha('mutation:both'),name:'commander_write_file',args,mutating:true,fingerprint:sha(canonical({name:'commander_write_file',args})),createdAt:Date.now(),expiresAt:Date.now()+600000};
  const [viaFront]=await Promise.all([call('commander_write_file',args),sockets.at(-1).send(JSON.stringify({type:'job',job}))]);
  await until(()=>got.some(r=>r.id===job.id),'reply over the channel');assert.ok(!viaFront.isError,JSON.stringify(viaFront));assert.equal(lines().filter(l=>l==='both').length,1,'one effect');
  assert.ok(!got.find(r=>r.id===job.id).response.isError);assert.deepEqual(got.find(r=>r.id===job.id).response.content,viaFront.content,'the same reply over both ways');
});

test('the relay is back before the computer: the call still finds it at the other door',async()=>{
  const offline=toolResult({state:'blocked',code:'MAC_AGENT_OFFLINE',dispatched:false},true),make=second=>createChannelClient({origin:'https://channel.example',token:'t'.repeat(64),catalog,standby:{invoke:async()=>second},fetchImpl:async()=>Response.json(offline)}).invoke('commander_ping',{});
  assert.equal((await make(toolResult({state:'completed'}))).structuredContent.state,'completed');assert.equal((await make(offline)).structuredContent.code,'MAC_AGENT_OFFLINE');
});
test('a reply that only got lost never sends the call a second way',async()=>{
  let second=0;const c=createChannelClient({origin:'https://channel.example',token:'t'.repeat(64),catalog,standby:{invoke:async()=>{second++;return toolResult({state:'completed'});}},fetchImpl:async()=>{throw Error('timeout');}});
  assert.equal((await c.invoke('commander_write_file',{callId:'x',content:'1'})).structuredContent.code,'CHANNEL_RESPONSE_NOT_OBSERVED');assert.equal(second,0);
});

test('a call that takes long goes on as an event stream, which a normal client reads like any other reply',async()=>{
  const origin='https://front.example',secret=crypto.randomBytes(32).toString('hex'),agentToken=crypto.randomBytes(32).toString('hex'),store=new Store(),kinds=[];
  const handle=createHandler({origin,secret,agentToken,store,catalog,streamAfterMs:300,queueOverride:{invoke:async(name,args)=>{await delay(args.sessionId==='slow'?900:5);if(args.sessionId==='broken'){await delay(600);throw Error('gone');}return toolResult({state:'completed',said:args.sessionId});},receipt:async()=>toolResult({state:'unknown'})}});
  const a=createAuth({origin,secret,agentToken,store}),c=a.register({redirect_uris:['https://claude.ai/api/mcp/auth_callback'],token_endpoint_auth_method:'none'}),verifier=crypto.randomBytes(40).toString('base64url');
  const params={client_id:c.client_id,redirect_uri:c.redirect_uris[0],response_type:'code',resource:origin+'/mcp',scope:'commander',state:'x',code_challenge_method:'S256',code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url')};
  const {access_token}=await a.token({grant_type:'authorization_code',resource:params.resource,client_id:c.client_id,redirect_uri:params.redirect_uri,code:new URL(a.consent(a.authorize(params))).searchParams.get('code'),code_verifier:verifier});
  const {Client}=await import('@modelcontextprotocol/sdk/client/index.js'),{StreamableHTTPClientTransport}=await import('@modelcontextprotocol/sdk/client/streamableHttp.js'),client=new Client({name:'x',version:'1'});
  await client.connect(new StreamableHTTPClientTransport(new URL(origin+'/mcp'),{requestInit:{headers:{authorization:'Bearer '+access_token}},fetch:async(u,i)=>{const r=await handle(new Request(u,i));if(i.method==='POST')kinds.push(r.headers.get('content-type'));return r;}}));
  const ask=id=>client.callTool({name:'commander_process_output',arguments:{sessionId:id}});
  kinds.length=0;assert.equal((await ask('quick')).structuredContent.said,'quick');assert.match(kinds[0],/^application\/json/);
  kinds.length=0;const t=Date.now();assert.equal((await ask('slow')).structuredContent.said,'slow');assert.match(kinds[0],/^text\/event-stream/);assert.ok(Date.now()-t<1600);
  assert.equal((await ask('broken')).structuredContent.state,'uncertain');await client.close();
});
