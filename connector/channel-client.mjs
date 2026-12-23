import crypto from 'node:crypto';
import {sha} from './auth.mjs';
import {canonical,toolResult} from './queue.mjs';

/** The tool list of the installed Commander, from the relay. Kept for some seconds; if the relay does not answer, the last known list stays. */
export function createCatalog({origin,token,shipped,ms=15000,fetchImpl=fetch,now=Date.now}){
  let value=shipped,until=0,asking=null;
  // A call does not wait for the list: the last known one is good enough, and a tool that is missing in it asks again.
  return (fresh=true)=>{
    if(now()<until)return Promise.resolve(value);
    const answer=asking??=(async()=>{
      try{const r=await fetchImpl(origin+'/catalog',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:'{}',signal:AbortSignal.timeout(4000)});if(!r.ok)throw Error('CHANNEL_HTTP_'+r.status);const c=await r.json();if(Array.isArray(c?.tools)&&c.tools.length)value=c;until=now()+ms;}
      catch{until=now()+10000;}finally{asking=null;}
      return value;
    })();
    return fresh?answer:Promise.resolve(value);
  };
}
// The channel is the normal way. When the relay itself is broken (it answers with an error of its own), a call goes through the
// standby queue instead, under the same operation ID: the journal on the computer runs an ID once, whichever way it comes.
// A reply that is only missing says nothing about the relay, and never causes a second dispatch.
// Netlify ends every request to an edge function after 60 seconds, also a stream (measured). So the reply comes before that, if necessary as "queued".
export const PATIENCE_MS=55000;
const BROKEN=/^CHANNEL_HTTP_(5\d\d|429)$/;
export function createChannelClient({origin,token,catalog,legacyReceipt,standby,health={until:0},fetchImpl=fetch}) {
  if(!/^https:\/\/[^/]+$/.test(origin)||!token||token.length<40)throw Error('INVALID_CHANNEL_CONFIG');
  const find=async name=>{for(const fresh of [false,true]){const t=(typeof catalog==='function'?await catalog(fresh):catalog).tools.find(t=>t.name===name);if(t)return t;}};
  async function request(path,value,signal) {
    if(standby&&Date.now()<health.until)throw Error('CHANNEL_HTTP_503');
    const response=await fetchImpl(origin+path,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify(value),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(28000)]):AbortSignal.timeout(28000)});
    if(!response.ok){if(BROKEN.test('CHANNEL_HTTP_'+response.status))health.until=Date.now()+15000;throw Error('CHANNEL_HTTP_'+response.status);}
    return response.json();
  }
  const state=r=>r.structuredContent?.state,uncertain=(id,callId,code,message)=>toolResult({state:'uncertain',operationId:id,callId:callId??null,code,retrySafe:false,...(message?{message}:{})},true);
  return {
    async invoke(name,args,signal) {
      const tool=await find(name);if(!tool)throw Error('UNKNOWN_TOOL');
      const mutating=tool.annotations?.readOnlyHint!==true;
      if(mutating&&!/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(args.callId??''))throw Error('STABLE_CALL_ID_REQUIRED');
      const id=sha(mutating?'mutation:'+args.callId:crypto.randomUUID());
      const now=Date.now(),job={id,name,args,mutating,fingerprint:sha(canonical({name,args})),createdAt:now,expiresAt:now+600000};
      // The relay answers after 25 seconds at the latest. Asking for the same job again only goes on waiting, as long as the computer is there.
      const end=now+PATIENCE_MS;
      try{for(;;){const r=await request('/invoke',{...job,wait:Math.max(500,Math.min(25000,end-Date.now()))},signal);if(state(r)!=='queued'||r.structuredContent.online!==true||Date.now()>end-500){
          // The relay runs, but the computer has not come back to it yet: for up to a minute it is still at the other door.
          if(standby&&r.structuredContent?.code==='MAC_AGENT_OFFLINE'){const other=await standby.invoke(name,args,signal,id,end);if(other.structuredContent?.code!=='MAC_AGENT_OFFLINE')return other;}
          return r;
        }}}
      catch(e){
        if(standby&&BROKEN.test(e.message)){const r=await standby.invoke(name,args,signal,id,end);if(r.structuredContent?.code!=='MAC_AGENT_OFFLINE')return r;}
        return uncertain(id,args.callId,'CHANNEL_RESPONSE_NOT_OBSERVED');
      }
    },
    ask:q=>request('/approve',q).catch(e=>{if(BROKEN.test(e.message))return {state:'relay'};throw e;}),approval:id=>request('/approval',{id}),
    async receipt(id) {
      if(!/^[a-f0-9]{64}$/.test(id??''))throw Error('INVALID_OPERATION_ID');
      let result,broken=false;
      try{result=await request('/receipt',{id});}catch(e){if(!standby||!BROKEN.test(e.message))throw e;broken=true;}
      if(broken||state(result)==='unknown'){
        const other=await legacyReceipt?.(id);if(other&&(!broken||state(other)!=='unknown'))return other;
        if(broken)return uncertain(id,null,'RELAY_RECORDS_PAUSED','Send the same call again with the same callId. The computer then gives the original reply, and nothing runs twice.');
      }
      return result;
    }
  };
}
