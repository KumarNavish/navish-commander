import {getStore} from '@netlify/blobs';
import {createHandler} from './handler.mjs';
import {createQueue} from './queue.mjs';
import {createCatalog,createChannelClient,PATIENCE_MS} from './channel-client.mjs';
import shipped from './catalog.json' with {type:'json'};
import buildInfo from './build.json' with {type:'json'};

let live=null;const health={until:0};                                       // one per running instance
export function netlifyHandler(req,env){
  if(!['CONNECTOR_ORIGIN','CONNECTOR_SECRET','CONNECTOR_AGENT_TOKEN'].every(k=>env(k)))
    return Response.json({error:'CONNECTOR_NOT_CONFIGURED'},{status:503,headers:{'cache-control':'no-store'}});
  const store=getStore({name:'commander-private',consistency:'strong'});
  let queueOverride,catalog=shipped;const standby=()=>createQueue({store,catalog,waitMs:PATIENCE_MS});
  if(env('CONNECTOR_CHANNEL_ORIGIN'))catalog=live??=createCatalog({origin:env('CONNECTOR_CHANNEL_ORIGIN'),token:env('CONNECTOR_CHANNEL_TOKEN'),shipped});
  if(env('CONNECTOR_CHANNEL_ORIGIN'))queueOverride=createChannelClient({origin:env('CONNECTOR_CHANNEL_ORIGIN'),token:env('CONNECTOR_CHANNEL_TOKEN'),catalog,
    legacyReceipt:createQueue({store,catalog}).receipt,standby:standby(),health});
  return createHandler({origin:env('CONNECTOR_ORIGIN'),secret:env('CONNECTOR_SECRET'),
    agentToken:env('CONNECTOR_AGENT_TOKEN'),approvals:queueOverride&&{ask:queueOverride.ask,state:queueOverride.approval},
    store,catalog,buildInfo,queueOverride,extraRedirects:env('CONNECTOR_OAUTH_REDIRECT_URIS')})(req);
}
