// The Mac only opens outbound TLS connections. The disk journal owns execution.
import {setTimeout as delay} from 'node:timers/promises';
import {encodeChannelMessage,MAX_CHANNEL_MESSAGE_BYTES} from './channel-codec.mjs';
import {boundResultEnvelope} from './result-envelope.mjs';

export async function runChannelAgent({origin,token,executeJob,stopped,signal,WebSocketImpl=WebSocket,log=console.error}) {
  if(!/^https:\/\/[^/]+$/.test(origin)||!token||token.length<40)throw Error('INVALID_CHANNEL_CONFIG');
  let backoff=1000;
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
          const message=await encodeChannelMessage(boundResultEnvelope({type:'result',id,fingerprint,response},MAX_CHANNEL_MESSAGE_BYTES));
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
          try{ws.send(JSON.stringify({type:'ready'}));}catch{disconnect();}
        };
        const onMessage=event=>{
          if(settled)return;
          lastSeen=Date.now();
          let message;
          try{message=JSON.parse(event.data);}catch{disconnect();return;}
          if(message?.type==='ready'){
            if(!ready){ready=true;log(JSON.stringify({event:'channel-ready'}));}
            backoff=1000;
            return;
          }
          if(message?.type==='ack'){acks.get(message.id)?.resolve();return;}
          if(message?.type!=='job'||stopped())return;
          const job=message.job;
          if(!job||typeof job.id!=='string'){disconnect();return;}
          if(inflight.has(job.id))return;
          if(inflight.size>=4){disconnect();return;}
          const running=Promise.resolve().then(()=>executeJob(job,upload))
            .catch(error=>{log(JSON.stringify({event:'job-not-acknowledged',id:job.id,code:error.message}));disconnect();})
            .finally(()=>{inflight.delete(job.id);onStop();});
          inflight.set(job.id,running);
        };
        const timer=setInterval(()=>{
          if(ws.readyState>=2){settle();return;}
          if(stopped()){onStop();return;}
          if(Date.now()-lastSeen>150000){disconnect();return;}
          if(ws.readyState===1&&Date.now()-lastPing>=30000){
            lastPing=Date.now();
            try{ws.send(JSON.stringify({type:'ping'}));}catch{disconnect();}
          }
        },1000);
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
    await Promise.allSettled(inflight.values());
    if(!stopped()){
      try{await delay(backoff,undefined,{signal});}
      catch(error){if(error.name!=='AbortError')throw error;}
      backoff=Math.min(backoff*2,60000);
    }
  }
}
