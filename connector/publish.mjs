#!/usr/bin/env node
/**
 * Publish the hosted part of this checkout: the Cloudflare Worker, then the optional Netlify front door.
 *   node connector/publish.mjs
 * Run it in a terminal: a sign-in that has expired opens in your browser. It never reads or prints credentials.
 */
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';import {setTimeout as sleep} from 'node:timers/promises';
import {connectorDigest} from './source-digest.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');process.chdir(root);
const config=JSON.parse(fs.readFileSync(process.argv[2]||path.join(os.homedir(),'.config/navish-chatgpt-connector/agent.json')));
const env={...process.env,WRANGLER_SEND_METRICS:'false'},channel='connector/channel/wrangler.jsonc';
const wrangler=(args,quiet)=>spawnSync(process.execPath,[path.join(root,'node_modules/wrangler/bin/wrangler.js'),...args],{env,encoding:'utf8',stdio:quiet?'pipe':'inherit'});
const digest=connectorDigest();
if(JSON.parse(fs.readFileSync('connector/build.json')).sourceSha256!==digest)throw Error('Run node connector/prepare-release.mjs first');
async function live(origin){
  let seen,why;
  for(let i=0;i<30;i++){try{const h=await (await fetch(origin+'/health',{cache:'no-store'})).json();if(h.error==='RELAY_NOT_STARTED'){why=h.reason;if(i>4)break;}seen=h.connector;if(seen?.sourceSha256===digest)return seen.version;}catch{}await sleep(2000);}
  throw Error(why?`Cloudflare does not start the relay: ${why}`:`${origin} still reports ${seen?.version??'nothing'}`);
}
if(!config.channelOrigin?.startsWith('https://'))throw Error('No hosted channel is configured');
if(/not logged in|not authenticated/i.test((r=>r.stdout+r.stderr)(wrangler(['whoami'],true)))){
  if(process.env.NAVISH_UPDATER){console.error('The Cloudflare sign-in has expired');process.exit(3);}
  console.log('Cloudflare sign-in has expired. Your browser opens now; choose Allow there.');
  if(wrangler(['login']).status!==0)throw Error('Cloudflare sign-in did not finish');
}
let broken;
console.log('1/2 Cloudflare Worker');
try{
  if(wrangler(['deploy','--config',channel]).status!==0)throw Error('The deploy did not finish');
  console.log('Live: '+await live(config.channelOrigin));
}catch(e){broken=e.message;console.error(broken+`\nTo go back: node node_modules/wrangler/bin/wrangler.js rollback --config ${channel}`);}
// The front door is a second address for the same relay. An older one keeps working with the new Worker.
if(new URL(config.origin).host.endsWith('.netlify.app')){
  const state=[path.join(root,'connector/.netlify/state.json'),path.join(root,'.netlify/state.json')].find(fs.existsSync);
  if(!state){console.log('2/2 Netlify front door: skipped, this checkout is not linked to its site');process.exit(broken?1:0);}
  console.log('2/2 Netlify front door');
  const r=spawnSync('npx',['--yes','netlify-cli@27.8.0','deploy','--prod','--context','production','--site',JSON.parse(fs.readFileSync(state)).siteId],{env,stdio:'inherit'});
  try{if(r.status!==0)throw Error('The deploy did not finish');console.log('Live: '+await live(config.origin));}
  catch(e){console.error(e.message+'\nThe Worker is updated. The front door can go back under Deploys on netlify.com.');process.exit(1);}
}
if(broken){console.log('Cloud chats go through the front door until the relay runs again.');process.exit(4);}
