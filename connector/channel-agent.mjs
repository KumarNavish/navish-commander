// The Mac only opens outbound TLS connections. The disk journal owns execution.
import {setTimeout as delay} from 'node:timers/promises';
import {encodeChannelMessage,MAX_CHANNEL_MESSAGE_BYTES} from './channel-codec.mjs';
import {boundResultEnvelopeWithJson} from './result-envelope.mjs';

// Many of these calls only wait for something that runs anyway.
export const DEFAULT_CHANNEL_MAX_INFLIGHT=48;
export const MAX_CHANNEL_INFLIGHT_LIMIT=64;

export async function runChannelAgent({origin,token,executeJob,stopped,signal,maxInflight=DEFAULT_CHANNEL_MAX_INFLIGHT,present,catalog,approve,receipt,onState,WebSocketImpl=WebSocket,log=console.error}) {
  if(!/^https:\/\/[^/]+$/.test(origin)||!token||token.length<40)throw Error('INVALID_CHANNEL_CONFIG');
  const concurrency=Number.isInteger(maxInflight)?Math.min(Math.max(1,maxInflight),MAX_CHANNEL_INFLIGHT_LIMIT):DEFAULT_CHANNEL_MAX_INFLIGHT;
  let backoff=1000,since=0;
  while(!stopped()){
    // A connection owns its deliveries, ACKs and execution slots. Drain its
    // jobs before advertising capacity again, so a reconnect cannot dispatch
    // over the old jobs or send an old result through a new socket.
    const inflight=new Map();
    try{
      await new Promise((resolve,reject)=>{
        const ws=new WebSocketImpl(origin.replace(/^https:/,'wss:')+'/agent',['navish-agent','token.'+token]);
        const acks=new Map();
        let lastSeen=Date.now(),lastPing=0,opened=false,ready=false,settled=false;
        const settle=()=>{
          if(settled)return;
          settled=true;
          clearInterval(timer);
          ws.removeEventListener('open',onOpen);
          ws.removeEventListener('message',onMessage);
          ws.removeEventListener('close',settle);
          signal?.removeEventListener('abort',onStop);
          for(const ack of acks.values())ack.reject(Error('CHANNEL_DISCONNECTED'));
          opened||stopped()?resolve():reject(Error('CHANNEL_CONNECT_FAILED'));
        };
        const disconnect=()=>{
          if(settled)return;
          settle();
          try{ws.close();}catch{}
        };
        const onStop=()=>{if(stopped()&&!inflight.size)disconnect();};
        const upload=async({id,fingerprint,response})=>{
          const {message:envelope,serialized}=boundResultEnvelopeWithJson({type:'result',id,fingerprint,response},MAX_CHANNEL_MESSAGE_BYTES,present);
          const message=await encodeChannelMessage(envelope,serialized);
          if(settled||ws.readyState!==1)throw Error('CHANNEL_DISCONNECTED');
          if(acks.has(id))throw Error('CHANNEL_ACK_ALREADY_PENDING');
          return new Promise((resolve,reject)=>{
            const finish=(complete,value)=>{
              clearTimeout(timer);
              acks.delete(id);
              complete(value);
            };
            const timer=setTimeout(()=>{
              finish(reject,Error('CHANNEL_ACK_TIMEOUT'));
              disconnect();
            },10000);
            acks.set(id,{resolve:()=>finish(resolve),reject:error=>finish(reject,error)});
            try{ws.send(message);}
            catch(error){finish(reject,error);disconnect();}
          });
        };
        const onOpen=()=>{
          if(settled)return;
          opened=true;lastSeen=Date.now();
          try{ws.send(JSON.stringify({type:'ready',maxInflight:concurrency,...(approve?{asks:true}:{}),...(receipt?{receipts:true}:{})}));}catch{disconnect();}
        };
        const onMessage=event=>{
          if(settled)return;
          lastSeen=Date.now();
          let message;
          try{message=JSON.parse(event.data);}catch{disconnect();return;}
          if(message?.type==='ready'){
            if(!ready){ready=true;log(JSON.stringify({event:'channel-ready',maxInflight:concurrency}));
              // The hosted side takes its tool list from this computer, so an update here is an update everywhere. An older hosted side does not know this message and must not get it.
              if(message.takesCatalog&&catalog)Promise.resolve().then(catalog).then(async c=>{const m=await encodeChannelMessage({type:'catalog',catalog:c});if(!settled&&ws.readyState===1)ws.send(m);}).catch(e=>log(JSON.stringify({event:'catalog-not-sent',code:e.message})));}
            since=Date.now();onState?.(true);
            return;
          }
          // A program wants to connect. Only the owner answers, in a window on this computer.
          if(message?.type==='approve'){if(approve)Promise.resolve().then(()=>approve(message)).catch(()=>'unanswered').then(answer=>{log(JSON.stringify({event:'connection-'+answer,client:String(message.client).slice(0,80)}));if(!settled&&ws.readyState===1)ws.send(JSON.stringify({type:'approval',id:message.id,answer}));});return;}
          // The journal here is the only lasting record of a call, so the relay asks it.
          if(message?.type==='receipt'){if(receipt)Promise.resolve().then(()=>receipt(String(message.id))).then(async r=>{
            const m=r.response?boundResultEnvelopeWithJson({type:'receipt',id:message.id,...r},MAX_CHANNEL_MESSAGE_BYTES,present):{message:{type:'receipt',id:message.id,...r}};
            const wire=await encodeChannelMessage(m.message,m.serialized);if(!settled&&ws.readyState===1)ws.send(wire);}).catch(e=>log(JSON.stringify({event:'receipt-not-sent',code:e.message})));return;}
          if(message?.type==='catalog'){log(JSON.stringify({event:'catalog-live',version:message.version,tools:message.tools}));return;}
          if(message?.type==='ack'){acks.get(message.id)?.resolve();return;}
          if(message?.type!=='job'||stopped())return;
          const job=message.job;
          if(!job||typeof job.id!=='string'){disconnect();return;}
          if(inflight.has(job.id))return;
          if(inflight.size>=concurrency){disconnect();return;}
          const running=Promise.resolve().then(()=>executeJob(job,upload))
            .catch(error=>{log(JSON.stringify({event:'job-not-acknowledged',id:job.id,code:error.message}));disconnect();})
            .finally(()=>{inflight.delete(job.id);onStop();});
          inflight.set(job.id,running);
        };
        // When an AbortSignal is provided, shutdown wakes immediately via the
        // abort listener, so the watchdog only needs to tick every 5s (5x fewer
        // idle Mac CPU wakeups). Without a signal, poll stopped() more promptly.
        const watchdogMs=signal?5000:250;
        const timer=setInterval(()=>{
          if(ws.readyState>=2){settle();return;}
          if(stopped()){onStop();return;}
          const now=Date.now();
          if(now-lastSeen>150000){disconnect();return;}
          if(ws.readyState===1&&now-lastPing>=30000){
            lastPing=now;
            try{ws.send(JSON.stringify({type:'ping'}));}catch{disconnect();}
          }
        },watchdogMs);
        ws.addEventListener('open',onOpen,{once:true});
        ws.addEventListener('message',onMessage);
        // Consume one late error even after settling. Some WebSocket versions
        // emit it synchronously from close(), or omit the close event.
        ws.addEventListener('error',disconnect,{once:true});
        ws.addEventListener('close',settle,{once:true});
        signal?.addEventListener('abort',onStop,{once:true});
        onStop();
      });
    }catch(error){
      log(JSON.stringify({event:'channel-unavailable',code:error.message,retryInMs:backoff}));
    }
    onState?.(false);                                          // at once: a slow job must not hold up the other way
    await Promise.allSettled(inflight.values());
    // Only a connection that lasted counts. One that ends right after its start must not come back every second all day.
    if(since&&Date.now()-since>20000)backoff=1000;since=0;
    if(!stopped()){
      // Bounded symmetric jitter (+/-15%) avoids synchronized reconnect storms.
      const waitMs=Math.round(backoff*(0.85+Math.random()*0.3));
      try{await delay(waitMs,undefined,{signal});}
      catch(error){if(error.name!=='AbortError')throw error;}
      backoff=Math.min(backoff*2,60000);
    }
  }
}
