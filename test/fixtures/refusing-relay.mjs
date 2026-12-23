// The real relay with a database that can refuse, as Cloudflare's free plan does after too many rows. Only for tests.
import relay,{CommanderChannel as Real} from '../../connector/channel/worker.mjs';
export default {fetch:(req,env)=>new URL(req.url).pathname.startsWith('/test/')?env.CHANNEL.get(env.CHANNEL.idFromName('owner'),{locationHint:'weur'}).fetch(req):relay.fetch(req,env)};
let refuse=false,cursors=[];
export class CommanderChannel extends Real{
  db(work,refused){
    return super.db(sql=>{if(refuse)throw Error('Exceeded allowed rows read in Durable Objects free tier.');return work({exec:(...a)=>{const c=sql.exec(...a);cursors.push(c);return c;}});},refused);
  }
  async fetch(req){
    const path=new URL(req.url).pathname;
    if(path==='/test/refuse'){refuse=true;return new Response('ok');}
    if(path==='/test/work'){refuse=false;return new Response('ok');}
    // What is left when Cloudflare puts this object away for some seconds and starts it again.
    if(path==='/test/put-away'){this.memory.clear();for(const k of ['live','tools','asked','paused','pausedUntil'])delete this[k];return new Response('ok');}
    if(path==='/test/rows'){const n=cursors.reduce((a,c)=>({read:a.read+c.rowsRead,written:a.written+c.rowsWritten}),{read:0,written:0});cursors=[];return Response.json(n);}
    return super.fetch(req);
  }
}
