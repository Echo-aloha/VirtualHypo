import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
assert.ok(import.meta.dirname.toLowerCase().startsWith((os.tmpdir()+path.sep).toLowerCase()));
const {wake,prepareAdapter}=await import('../src/dev-demand.mjs');
const fail=code=>Object.assign(new Error(code),{code});
for(const ms of [61669,135000]){
 let t=0,launches=0,sent=0;
 const clock={now:()=>t,pause:async n=>{t+=n},launch:async()=>{launches++}};
 const state=await prepareAdapter(async()=>{
   if(t<ms)throw fail('ADAPTER_UNAVAILABLE');
   sent++;return 'OFF';
 },()=>{},()=>false,clock);
 assert.equal(state,'OFF');assert.equal(sent,1);assert.equal(launches,1);
 t=0;
 const status={scope:'linux-dev',platform:'linux',identity:'OS_PIPE',dispatchable:false};
 const r=await wake('linux','submit',async()=>({...status,acceptsDevelopmentJobs:t>=ms,
  controllerPhase:t>=ms?'CONTROL_READY':'RECOVERING'}),{...clock,query:async()=>({state:4})});
 assert.equal(r.acceptsDevelopmentJobs,true);
 console.log('PASS cold wait',ms,'one launch and one connected inspect');
}
let t=0,tries=0;
const io={now:()=>t,pause:async n=>{t+=n},launch:async()=>{},query:async()=>({state:4})};
await assert.rejects(prepareAdapter(async()=>{tries++;throw fail('DEADLINE')},()=>{},()=>false,io),{code:'DEADLINE'});
assert.equal(tries,1);
await assert.rejects(prepareAdapter(async()=>{throw fail('ADAPTER_UNAVAILABLE')},()=>{},()=>false,io),{code:'ADAPTER_WAKE_DEADLINE'});
assert.equal(t,180000);
await assert.rejects(wake('linux','submit',async()=>({scope:'linux-dev',platform:'linux',identity:'OS_PIPE',dispatchable:false,
 state:'BLOCKED',controllerPhase:'CONTROL_READY',acceptsDevelopmentJobs:false,currentBlock:'DEADLINE'}),io),
 e=>e.code==='DEADLINE'&&e.diagnostic.delivery==='NONE'&&e.diagnostic.stage==='BEFORE_SUBMIT');
console.log('PASS bounded wait, no replay on authenticated connection timeout, blocked before project begin');
const a=fs.readFileSync(new URL('../deploy/dev-adapter.ps1',import.meta.url),'utf8');
assert.match(a,/OwnVm[\s\S]+\$null=InventoryD\s+DemandGrant[\s\S]+parentRead.CanRead[\s\S]+\$pipe=OpenEndpoint/);
assert.match(a,/function PowerRequest\(\$q\)\{[^}]+\$v=InventoryD/);
console.log('PASS static pre-listen inventory and in-request validation retained');
