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
    if(path==='/test/put-away'){this.memory.clear();for(const k of ['live','tools','asked','swept','paused','pausedUntil'])delete this[k];return new Response('ok');}
    if(path==='/test/old-records'){this.ctx.storage.sql.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<5000) INSERT INTO jobs SELECT 'old'||i,'f',iif(i%2,'{"mutating":true}','{"mutating":false}'),'{}',1 FROM n`);return new Response('ok');}
    if(path==='/test/rows'){const n=cursors.reduce((a,c)=>a+c.rowsRead,0);cursors=[];return Response.json({read:n,records:this.ctx.storage.sql.exec('SELECT count(*) AS n FROM jobs').one().n});}
    return super.fetch(req);
  }
}
