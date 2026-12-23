import crypto from 'node:crypto';
import {sha} from './auth.mjs';
export const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
export const toolResult=(value,isError=false)=>({content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value,isError});
export function createQueue({store,catalog,now=()=>Date.now(),waitMs=40000,delay=ms=>new Promise(r=>setTimeout(r,ms))}) {
  const find=async name=>(typeof catalog==='function'?await catalog():catalog).tools.find(t=>t.name===name);
  async function receipt(id) {
    if(!/^[a-f0-9]{64}$/.test(id))throw Error('INVALID_OPERATION_ID');
    const result=await store.get('results/'+id,{type:'json',consistency:'strong'});
    if(result)return result.response;
    const request=await store.get('requests/'+id,{type:'json',consistency:'strong'});
    return toolResult({state:request?'queued':'unknown',operationId:id,callId:request?.args?.callId??null,retrySafe:false,
      message:request?'Receipt not observed. Inspect this same operation ID; never submit a new mutation ID.':'No matching request exists.'});
  }
  async function invoke(name,args,signal,given,end=Infinity) {
    const tool=await find(name);if(!tool)throw Error('UNKNOWN_TOOL');
    const mutating=tool.annotations?.readOnlyHint!==true;
    if(mutating&&!/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(args.callId??''))throw Error('STABLE_CALL_ID_REQUIRED');
    const id=given??sha(mutating?'mutation:'+args.callId:crypto.randomUUID());
    const fingerprint=sha(canonical({name,args}));
    // Everything that does not depend on each other shares one round trip, and the pending entry carries the job itself: two round trips
    // to the computer in place of five. The first writer of an ID wins, so the same ID never stands for two different calls.
    const candidate={id,name,args,mutating,fingerprint,createdAt:now(),expiresAt:now()+600000};
    const [saved,existing,heartbeat]=await Promise.all([
      store.setJSON('requests/'+id,candidate,{onlyIfNew:true}),
      store.get('results/'+id,{type:'json',consistency:'strong'}),
      store.get('agent/heartbeat',{type:'json',consistency:'strong'})]);
    const request=saved.modified?candidate:await store.get('requests/'+id,{type:'json',consistency:'strong'});
    if(!request||request.fingerprint!==fingerprint)throw Error('CALL_ID_CONFLICT');
    if(existing?.fingerprint===fingerprint)return existing.response;
    if(saved.modified&&(!heartbeat||now()-heartbeat.at>180000)){
      await store.delete('requests/'+id);
      return toolResult({state:'blocked',code:'MAC_AGENT_OFFLINE',dispatched:false,retrySafe:false},true);
    }
    // A publication acknowledgement can be lost. Publishing the identical
    // durable request again only restores queue visibility, never a new intent.
    await store.setJSON('pending/'+id,request,{onlyIfNew:true});
    const from=now(),until=Math.min(from+waitMs,end);
    while(now()<until&&!signal?.aborted){const r=await store.get('results/'+id,{type:'json',consistency:'strong'});if(r?.fingerprint===fingerprint)return r.response;const age=now()-from;await delay(age<3000?50:age<10000?200:1000);}
    return receipt(id);
  }
  async function complete({id,fingerprint,response}) {
    if(!/^[a-f0-9]{64}$/.test(id??''))throw Error('INVALID_OPERATION_ID');
    if(!/^[a-f0-9]{64}$/.test(fingerprint??'')||!response||!Array.isArray(response.content))throw Error('INVALID_RESULT');
    // One write, because somebody is waiting for it. Whoever reads it checks that it belongs to the call.
    await Promise.all([store.setJSON('results/'+id,{response,finishedAt:now(),fingerprint},{onlyIfNew:true}),store.delete('pending/'+id)]);
    return {accepted:true,id};
  }
  return {invoke,receipt,complete};
}
