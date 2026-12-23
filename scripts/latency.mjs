#!/usr/bin/env node
/** How long one small command takes, as an agent feels it: node scripts/latency.mjs [commands] [pause in ms]. The pause stands for the thinking of the agent. */
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {setTimeout as sleep} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
const [N=30,GAP=250]=process.argv.slice(2).map(Number),root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lat-'))),c=new Client({name:'latency',version:'1'});
await c.connect(new StdioClientTransport({command:process.execPath,args:['src/server.mjs'],stderr:'ignore',env:{PATH:process.env.PATH,HOME:os.homedir(),NAVISH_STATE_DIR:root+'/s',NAVISH_CONFIG_DIR:root+'/c',NAVISH_DATA_DIR:root+'/d'}}));
const q=(l,p)=>l.sort((a,b)=>a-b)[Math.floor(l.length*p)].toFixed(0);
for(const [name,tool,args] of [['command','start_process',k=>({callId:'l'+k,command:'true'})],['write a file','write_file',k=>({callId:'w'+k,path:root+'/f'+k,content:'x'})],['read a file','read_file',()=>({path:root+'/f0'})]]){
  const t=[];for(let k=0;k<N;k++){const s=performance.now();const r=await c.callTool({name:'commander_'+tool,arguments:args(k)});if(r.isError)throw Error(JSON.stringify(r.content));t.push(performance.now()-s);await sleep(GAP);}console.log(`${name.padEnd(14)} median ${q(t,.5)} ms, 95% below ${q(t,.95)} ms`);}
await c.close();fs.rmSync(root,{recursive:true,force:true});
