import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {WebStandardStreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createAuth,escapeHtml,SCOPE,sha} from './auth.mjs';
import {createQueue,toolResult} from './queue.mjs';

// no-referrer makes browsers send Origin: null on form POSTs. same-origin
// preserves our consent origin check without leaking OAuth URLs cross-site.
const headers={'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'same-origin'};
const json=(v,status=200,extra={})=>new Response(JSON.stringify(v),{status,headers:{...headers,'content-type':'application/json',...extra}});
const callIdPattern=/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const receiptTool={name:'commander_connector_receipt',description:'Read the reply of an earlier call that was lost or queued, without running it again. Give its callId, or the operationId of a read.',
  inputSchema:{type:'object',properties:{operationId:{type:'string',pattern:'^[a-f0-9]{64}$'},callId:{type:'string',pattern:callIdPattern.source}},oneOf:[{required:['operationId']},{required:['callId']}],additionalProperties:false},
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}};

const REASONS={relay:'The relay on Cloudflare does not run now, and a new connection needs it. Programs that are already connected go on. Try again after midnight UTC, when its daily limits start again.',offline:'Your computer is not reachable. It must be on and online, with Commander running.',busy:'Your computer is already asking you something. Answer that window first, then try again.',denied:'You did not allow it. For ten minutes nobody can ask again.',
  paused:'A request was refused a short time ago. Try again in a few minutes.',unanswered:'Nobody answered on your computer. Try again when you are there.',unknown:'This request is over. Start again from the program that you want to connect.',old:'The Commander on your computer is too old for this. Update it first.'};
const who=url=>url.hostname==='claude.ai'?'Claude':url.hostname==='chatgpt.com'?'ChatGPT':/^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname)?'A program on a computer':url.hostname;
const page=(title,content,callbackOrigin,refresh='')=>new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">${refresh}<title>${escapeHtml(title)}</title><style>body{font:18px system-ui;max-width:600px;margin:10vh auto;padding:24px;color:#17332d}button{font:inherit;padding:12px 24px;margin:16px 0;background:#17332d;color:white;border:0;border-radius:8px}b{font:600 34px ui-monospace,monospace;letter-spacing:.15em}</style>${content}</html>`,
  // Chromium checks form-action on the 303 OAuth callback as well. Use only the exact callback origin already authorized for this client.
  {headers:{...headers,'content-type':'text/html; charset=utf-8','content-security-policy':`default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${callbackOrigin}; frame-ancestors 'none'; base-uri 'none'`}});
const waiting=(ticket,code,callbackOrigin)=>page('Waiting for your computer',`<h1>Look at your computer</h1><p>A window there shows this code. Click Allow if it is the same.</p><p><b>${escapeHtml(code)}</b></p>`,callbackOrigin,`<meta http-equiv="refresh" content="1;url=/oauth/wait?ticket=${encodeURIComponent(ticket)}">`);

/**
 * Most calls are answered at once, as JSON. Hosts and proxies want to see the head of a reply after 40 seconds at the latest, so a call
 * that takes longer goes on as an event stream with a sign of life every ten seconds, and one call can wait for minutes.
 */
async function inTime(done,id,streams,ms){
  if(!streams)return done;
  let timer;const early=await Promise.race([done,new Promise(r=>{timer=setTimeout(r,ms);})]);clearTimeout(timer);if(early)return early;
  const text=new TextEncoder();let beat;
  return new Response(new ReadableStream({
    start(c){
      const put=t=>{try{c.enqueue(text.encode(t));}catch{clearInterval(beat);}};put(': working\n\n');beat=setInterval(()=>put(': working\n\n'),10000);
      done.then(r=>r.text()).catch(()=>JSON.stringify({jsonrpc:'2.0',id:id??null,error:{code:-32603,message:'The reply was lost. Read it with commander_connector_receipt and the same callId.'}}))
        .then(t=>{put('event: message\ndata: '+t+'\n\n');clearInterval(beat);try{c.close();}catch{}});
    },cancel(){clearInterval(beat);}
  }),{headers:{...headers,'content-type':'text/event-stream','cache-control':'no-store, no-transform'}});
}
export function createHandler({origin,secret,agentToken,store,catalog:given,approvals,waitMs=40000,streamAfterMs=15000,buildInfo,queueOverride,extraRedirects}) {
  const auth=createAuth({origin,secret,agentToken,store,extraRedirects});
  // A list that never changes, or a function that gives the newest one.
  const current=typeof given==='function'?given:()=>given;
  const legacyQueue=createQueue({store,catalog:current,waitMs});
  const queue=queueOverride??legacyQueue;
  const protectedTools=catalog=>[...catalog.tools,receiptTool].map(t=>({...t,securitySchemes:[{type:'oauth2',scopes:[SCOPE]}],_meta:{...t._meta,securitySchemes:[{type:'oauth2',scopes:[SCOPE]}]}}));
  async function body(req,form=false) {
    const parts=[];let size=0;
    if(req.body){
      const reader=req.body.getReader();
      try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;
        if(size>262144){await reader.cancel();throw Error('BODY_TOO_LARGE');}parts.push(value);}}
      finally{reader.releaseLock();}
    }
    const raw=Buffer.concat(parts).toString('utf8');
    return form?Object.fromEntries(new URLSearchParams(raw)):JSON.parse(raw||'{}');
  }
  return async function handler(req) {
    const began=Date.now();
    const u=new URL(req.url),p=u.pathname;
    if(u.origin!==origin)return json({error:'INVALID_HOST'},400);
    try {
      let catalog=p==='/mcp'?null:await current(p==='/health');
      if(req.method==='GET'&&p==='/health')return json({service:'navish-commander-personal',transport:'authenticated-mcp',version:catalog.version,connector:buildInfo??null});
      if(req.method==='GET'&&p==='/.well-known/oauth-protected-resource')return json(auth.protectedMetadata);
      if(req.method==='GET'&&p==='/.well-known/oauth-authorization-server')return json(auth.metadata);
      if(req.method==='POST'&&p==='/oauth/register')return json(auth.register(await body(req)),201);
      if(req.method==='GET'&&p==='/oauth/authorize') {
        const params=Object.fromEntries(u.searchParams);
        const context=auth.authorize(params);
        return page('Connect Navish Commander',`<h1>Connect Commander</h1><p>${escapeHtml(who(auth.callback(context)))} wants to run commands, read files and use apps on your computer.</p><p>Your computer will ask you whether that is right. There is no password.</p><form method="post" action="/oauth/authorize"><input type="hidden" name="context" value="${escapeHtml(context)}"><button type="submit">Ask my computer</button></form>`,auth.callback(context).origin);
      }
      if(req.method==='POST'&&p==='/oauth/authorize') {
        if(req.headers.get('origin')!==origin)return json({error:'INVALID_ORIGIN'},403);
        const {context}=await body(req,true),code=Array.from(crypto.getRandomValues(new Uint8Array(4)),x=>'ACDEFHJKLMNPQRTUVWXY347'[x%23]).join(''),back=auth.callback(context);
        const asked=await approvals?.ask({code,client:who(back),address:req.headers.get('cf-connecting-ip')??req.headers.get('x-nf-client-connection-ip')??''})??{state:'offline'};
        if(asked.state!=='waiting')return page('Not connected',`<h1>Not connected</h1><p>${escapeHtml(REASONS[asked.state]??REASONS.offline)}</p>`,back.origin);
        return waiting(auth.ticket(context,asked.id,code),code,back.origin);
      }
      if(req.method==='GET'&&p==='/oauth/wait') {
        const value=u.searchParams.get('ticket'),t=auth.ticketed(value),back=auth.callback(t.context),{state}=await approvals.state(t.approval);
        if(state==='waiting')return waiting(value,t.code,back.origin);
        // One yes connects once.
        if(state==='allowed'&&(await store.setJSON('used-approvals/'+t.approval,{at:Date.now()},{onlyIfNew:true})).modified)return new Response(null,{status:303,headers:{...headers,location:auth.consent(t.context)}});
        return page('Not connected',`<h1>Not connected</h1><p>${escapeHtml(REASONS[state]??REASONS.unknown)}</p>`,back.origin);
      }
      if(req.method==='POST'&&p==='/oauth/token')return json(await auth.token(await body(req,true)));
      if(p.startsWith('/agent/')) {
        if(!auth.agent(req.headers.get('authorization')))return json({error:'UNAUTHORIZED'},401);
        if(req.method==='POST'&&p==='/agent/heartbeat') {
          await store.setJSON('agent/heartbeat',{at:Date.now(),version:catalog.version});return json({accepted:true});
        }
        if(req.method==='POST'&&p==='/agent/result')return json(await legacyQueue.complete(await body(req)));
        return json({error:'NOT_FOUND'},404);
      }
      if(p!=='/mcp')return json({error:'NOT_FOUND'},404);
      let identity;
      try{identity=auth.access(req.headers.get('authorization'));}
      catch{return json({error:'AUTHENTICATION_REQUIRED'},401,{'www-authenticate':auth.challenge});}
      const requestOrigin=req.headers.get('origin');
      if(!auth.requestOriginAllowed(requestOrigin,identity.client_id))return json({error:'INVALID_ORIGIN'},403);
      const parsed=req.method==='POST'?await body(req):undefined;
      catalog=await current([parsed].flat().some(m=>m?.method==='tools/list'));
      const server=new Server({name:'navish-commander-personal',version:catalog.version},{capabilities:{tools:{}},
        // What Commander can do comes from the installed version. Only the last sentences are about this relay.
        instructions:(catalog.instructions??'Runs shell commands, file work, searches, browser steps and parallel batches on the computer of the owner, for work the owner authorized. You do the thinking; Commander only executes.')
          +' queued means that the reply is still on its way: read it with commander_connector_receipt and the same callId. After a denied action, stop that action and do not try another route. The computer must be online.'});
      server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:protectedTools(catalog)}));
      server.setRequestHandler(CallToolRequestSchema,async r=>{
        const args=r.params.arguments??{},callId=args.callId;
        try{
          if(r.params.name==='commander_connector_receipt'){
            if((!!args.operationId===!!callId)||(callId&&!callIdPattern.test(callId)))throw Error('INVALID_OPERATION_ID');
            return await queue.receipt(args.operationId??sha('mutation:'+callId));
          }
          return await queue.invoke(r.params.name,args,req.signal);
        }catch(e){
          if(['UNKNOWN_TOOL','STABLE_CALL_ID_REQUIRED','CALL_ID_CONFLICT','INVALID_OPERATION_ID'].includes(e.message))
            return toolResult({state:'failed',code:e.message,dispatched:false,retrySafe:false},true);
          // A store acknowledgement may be lost after queue publication. Never
          // turn that observation failure into permission to replay a mutation.
          return toolResult({state:'uncertain',code:'CONNECTOR_RESPONSE_NOT_OBSERVED',retrySafe:false,
            ...(callIdPattern.test(callId??'')?{callId,operationId:sha('mutation:'+callId)}:{})},true);
        }
      });
      const transport=new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
      await server.connect(transport);
      const done=transport.handleRequest(req,{parsedBody:parsed,authInfo:{token:'[authenticated]',clientId:identity.client_id,scopes:[SCOPE]}}).finally(()=>server.close());
      // Where the time of a call goes, without what it says: the kind of request, the tool, when it came and how long it took here.
      const m=[parsed].flat()[0];done.finally(()=>console.log(JSON.stringify({mcp:m?.method??req.method,...(m?.params?.name?{tool:String(m.params.name).slice(0,64)}:{}),at:began,ms:Date.now()-began}))).catch(()=>{});
      return await inTime(done,parsed?.id,/text\/event-stream/.test(req.headers.get('accept')??''),streamAfterMs);
    }catch(e){return json({error:'invalid_request'},400);}
  };
}
