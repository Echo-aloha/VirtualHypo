// No real SCM, task scheduler, process, network, database or VM.
import assert from 'node:assert/strict';
import {wake,parseQuery,idleCandidate,prepareAdapter} from '../src/dev-demand.mjs';
const ident={identity:'OS_PIPE',platform:'linux',scope:'linux-dev',dispatchable:false};
const ready={...ident,controllerPhase:'CONTROL_READY',acceptsDevelopmentJobs:true};
const idle={...ready,idleExiting:true,acceptsDevelopmentJobs:false};
const starting={...ident,controllerPhase:'RECOVERING',acceptsDevelopmentJobs:false};
for(const [state,exit] of [[1,1077],[1,1067],[2,0],[3,0],[4,0]]){
  const raw='SERVICE_NAME: VirtualHypoV3-A2-Linux\r\n TYPE : 10  WIN32_OWN_PROCESS\r\n STATE : '+state+'  NAME\r\n WIN32_EXIT_CODE : '+exit+' (0x0)\r\n';
  assert.deepEqual(parseQuery(raw),{state,exit});
  assert.deepEqual(parseQuery(raw.replace('TYPE','类型').replace('STATE','状态')),{state,exit});
  assert.throws(()=>parseQuery(raw.replace('10  WIN32','20  WIN32')));
}
assert.throws(()=>parseQuery('missing SCM'));
function simulate(states,views=[ready]){
  let time=0,starts=0,probes=0;
  const next=a=>a.length===1?a[0]:a.shift();
  const io={query:async()=>{const [state,exit=0]=next(states);return {state,exit};},
    start:async()=>{starts++;},limit:5000,now:()=>time,pause:async m=>{time+=m;}};
  const status=async()=>{probes++;const v=next(views);if(v instanceof Error)throw v;return v;};
  return {io,status,counts:()=>({starts,probes}),call:(op='submit')=>wake('linux',op,status,io)};
}
for(const code of [0,1077]){
  const cold=simulate([[1,code],[2],[4]],[starting,ready]);
  assert.equal(await cold.call(),ready);
  assert.deepEqual(cold.counts(),{starts:1,probes:2});
}
const warm=simulate([[4]]);
assert.equal(await warm.call(),ready);
assert.equal(warm.counts().starts,0);
const retiring=simulate([[4],[3],[1],[2],[4]],[idle,ready]);
assert.equal(await retiring.call(),ready);
assert.equal(retiring.counts().starts,1);
const crash=simulate([[1,1067],[1,1067],[2],[4]],[starting,ready]);
assert.equal(await crash.call(),ready);assert.equal(crash.counts().starts,0);
for(const states of [[[1,1067]],[[2]],[[3]],[[1,1067],[1,0]]]){
  const fail=simulate(states);
  await assert.rejects(fail.call(),e=>e.code==='WAKE_DEADLINE'&&e.diagnostic.delivery==='NONE');
  assert.equal(fail.counts().starts,0);
}
const denied=simulate([[1,1077]]);
denied.io.start=async()=>{throw Error('ADMIN_DISABLED');};
await assert.rejects(denied.call(),/ADMIN_DISABLED/);
const blocked=simulate([[4]],[{...starting,state:'BLOCKED',currentBlock:'GRANT_REVOKED'}]);
assert.equal((await blocked.call('nodeStatus')).currentBlock,'GRANT_REVOKED');
await assert.rejects(blocked.call(),{code:'GRANT_REVOKED'});
await assert.rejects(simulate([[4]],[{...ready,identity:'SYNTHETIC'}]).call(),/SERVICE_SCOPE/);
await assert.rejects(simulate([[4]],[{...ready,dispatchable:true}]).call(),/SERVICE_SCOPE/);
await assert.rejects(simulate([[4]],[Error('IDENTITY_UNCONFIRMED')]).call(),/IDENTITY_UNCONFIRMED/);
const race=simulate([[4],[3],[1],[4]],[Object.assign(Error(),{code:'SCM_NOT_RUNNING'}),ready]);
assert.equal(await race.call(),ready);assert.equal(race.counts().starts,1);
assert.equal(await simulate([[4]],[starting]).call('nodeStatus'),starting);
const windows={...ident,platform:'windows'};
assert.equal(await wake('windows','nodeStatus',async()=>windows,warm.io),windows);
const windowsStatus={...windows,scope:'windows-dev',acceptsDevelopmentJobs:false,taskAuthorization:'NONE'};
assert.equal(await wake('windows','nodeStatus',async()=>windowsStatus,warm.io),windowsStatus);
const windowsOff=simulate([[1,1077]]);
await assert.rejects(wake('windows','nodeStatus',windowsOff.status,windowsOff.io),/SCM_NOT_RUNNING/);
assert.deepEqual(windowsOff.counts(),{starts:0,probes:0});
await assert.rejects(wake('windows','nodeStatus',async()=>({...windowsStatus,acceptsDevelopmentJobs:true}),warm.io),/SERVICE_SCOPE/);
await assert.rejects(wake('linux','nodeStatus',async()=>({...windowsStatus,platform:'linux'}),warm.io),/SERVICE_SCOPE/);
await assert.rejects(wake('other','nodeStatus',async()=>ready,warm.io),/INVALID_PLATFORM/);
let running=false,winners=0;
const parallel={query:async()=>({state:running?4:1,exit:0}),start:async()=>{if(!running){running=true;winners++;}},pause:async()=>{}};
assert.equal((await Promise.all(Array.from({length:8},()=>wake('linux','submit',async()=>ready,parallel)))).length,8);
assert.equal(winners,1);
const empty={node:{eligibility:'CLOSED'},slot:null,queued:[]},off={stage:'OFF',guestBoot:null,blocked:null};
assert.ok(idleCandidate(empty,off,90000,90000));
for(const v of [{slot:{}},{queued:['j']},{node:{eligibility:'QUARANTINED'}},{node:{eligibility:'MAINTENANCE'}}])
  assert.ok(!idleCandidate({...empty,...v},off,90000,90000));
for(const t of [{blocked:'UNKNOWN'},{stage:'HISTORY'},{guestBoot:'live'}])
  assert.ok(!idleCandidate(empty,{...off,...t},90000,90000));
assert.ok(!idleCandidate(empty,off,89999,90000) && !idleCandidate(empty,off,90000,0));
let ms=0,launches=0;
const io={now:()=>ms,pause:async n=>{ms+=n;},launch:async()=>{launches++;}};
const prep=inspect=>prepareAdapter(inspect,()=>{},()=>false,io);
assert.equal(await prep(async()=>'RUNNING'),'RUNNING');
assert.equal(launches,0);
const absent=()=>{throw Error('ADAPTER_UNAVAILABLE');};
assert.equal(await prep(async()=>ms>=3000?'OFF':absent()),'OFF');
assert.equal(launches,1);
await assert.rejects(prep(async()=>{throw Error('ADAPTER_AUTH');}),/ADAPTER_AUTH/);
assert.equal(launches,1);
await assert.rejects(prep(absent),/ADAPTER_WAKE_DEADLINE/);
assert.equal(launches,2); // A successful launch is never replayed while readiness is pending.
let refused=0;
const unavailable={...io,launch:async()=>{
  refused++;
  throw Object.assign(Error('ADAPTER_START_REFUSED'),{code:'ADAPTER_START_REFUSED'});
}};
await assert.rejects(prepareAdapter(absent,()=>{},()=>false,unavailable),/ADAPTER_WAKE_DEADLINE/);
assert.equal(refused,2);
console.log('DEMAND_PASS cold boot1077 warm concurrent idle-race recovery no-restart-on-failure disabled identity pending queue stop');
