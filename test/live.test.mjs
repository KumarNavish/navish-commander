/** One session of a client lives through several versions of Commander. */
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {fileURLToPath} from 'node:url';import {setTimeout as sleep} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';import {ToolListChangedNotificationSchema} from '@modelcontextprotocol/sdk/types.js';
const live=fileURLToPath(new URL('../src/live.mjs',import.meta.url)),modules=fileURLToPath(new URL('../node_modules',import.meta.url));
function release(root,name,{broken=false,extra=''}={}){
  const dir=path.join(root,name);fs.mkdirSync(path.join(dir,'src'),{recursive:true});fs.symlinkSync(modules,path.join(dir,'node_modules'));
  fs.writeFileSync(path.join(dir,'src/server.mjs'),broken?'process.exit(3)':`import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';import {z} from 'zod';
const s=new McpServer({name:'x',version:'${name}'});s.registerTool('version',{},async()=>({content:[{type:'text',text:'${name}'}]}));s.registerTool('slow',{},async()=>{await new Promise(r=>setTimeout(r,600));return {content:[{type:'text',text:'slow ${name}'}]}});s.registerTool('die',{},async()=>process.exit(9));${extra}await s.connect(new StdioServerTransport());`);
  return dir;
}
const point=(link,to)=>{fs.symlinkSync(to,link+'.new');fs.renameSync(link+'.new',link);};
test('a new version takes over between two calls; a broken one does not; a crash does not end the session',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nc-live-')),link=path.join(root,'current');point(link,release(root,'one'));
  const c=new Client({name:'t',version:'1'}),t=new StdioClientTransport({command:process.execPath,args:[live],env:{...process.env,NAVISH_CURRENT:link},stderr:'ignore'});let news=0;c.setNotificationHandler(ToolListChangedNotificationSchema,()=>{news++;});
  const text=async name=>(await c.callTool({name,arguments:{}})).content[0].text;
  try{
    await c.connect(t);assert.equal(await text('version'),'one');
    // A call in progress ends in the old version. The next one is answered by the new one.
    const slow=text('slow');await sleep(100);point(link,release(root,'two',{extra:"s.registerTool('added',{},async()=>({content:[{type:'text',text:'new'}]}));"}));assert.equal(await slow,'slow one');
    for(let k=0;k<100&&!news;k++)await sleep(50);assert.equal(news,1);assert.equal(await text('version'),'two');assert.ok((await c.listTools()).tools.some(t=>t.name==='added'));assert.equal(await text('added'),'new');
    // Calls during the change-over are not lost.
    point(link,release(root,'three'));const all=await Promise.all(Array.from({length:40},async(_,k)=>{await sleep(k*90);return text('version');}));assert.ok(all.every(v=>v==='two'||v==='three'));assert.equal(all.at(-1),'three');
    point(link,release(root,'four',{broken:true}));await sleep(3500);assert.equal(await text('version'),'three','a version that does not start changes nothing');
    await assert.rejects(text('die'),/not known/);
    point(link,release(root,'five'));for(let k=0;k<100;k++){if(await text('version').catch(()=>'')==='five')break;await sleep(50);}assert.equal(await text('version'),'five');
  }finally{await c.close();fs.rmSync(root,{recursive:true,force:true});}
});
test('without an installation the folder of the extension itself is used',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nc-live-')),c=new Client({name:'t',version:'1'});
  try{await c.connect(new StdioClientTransport({command:process.execPath,args:[live],env:{...process.env,NAVISH_CURRENT:path.join(root,'none'),NAVISH_CONFIG_DIR:root+'/c',NAVISH_STATE_DIR:root+'/s',NAVISH_DATA_DIR:root+'/d'},stderr:'ignore'}));
    assert.match(c.getServerVersion().version,/^\d/);assert.ok((await c.listTools()).tools.length>30);assert.match(c.getInstructions(),/ego lite/);}finally{await c.close();fs.rmSync(root,{recursive:true,force:true});}
});
