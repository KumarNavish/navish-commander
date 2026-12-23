import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
// "mcp": only the tests of the server, for example against an unpacked bundle.
const selected=process.argv[2]==='mcp'?[]:[
  'control-crypto','control-poll','controller-hardening','metadata-contention',
  'metadata-deadline','native-wiring','remote-outcome','sender-safety','file-pagination'
].map(n=>`runtime/test/${n}.test.mjs`);
if(process.argv[2]!=='mcp')selected.push('runtime/test/runtime/runtime.test.mjs');
selected.push(...fs.readdirSync('test').filter(f=>f.endsWith('.test.mjs')).map(f=>'test/'+f));
// Tests read results as data; people and models get text. Text output has its own tests.
const env={...process.env,NAVISH_RESULT_FORMAT:'structured',NAVISH_HISTORICAL_JOBS:'1'};
if(fs.existsSync('.venv/bin/python3'))env.PATH=process.cwd()+'/.venv/bin:'+env.PATH;
const result=spawnSync(process.execPath,['--test','--test-concurrency=2',...selected],{stdio:'inherit',env});
process.exitCode=result.status??1;
