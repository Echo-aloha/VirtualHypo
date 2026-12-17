// Run only from a disposable host copy. No service/Hyper-V integration.
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';

function section(file,start,end){
  const text=readFileSync(new URL('../../'+file,import.meta.url),'utf8');
  const i=text.indexOf(start),j=end?text.indexOf(end,i):text.length;
  assert(i>=0&&j>i);
  return text.slice(i,j).replaceAll('export ','');
}
const fail=code=>Object.assign(Error(code),{code});
const wakeWindows=runInNewContext(section('windows/image/src/windows-demand.mjs.in','export async function wakeWindows')+
  '\nwakeWindows',{failure:fail,requireOwnerEnabled:()=>{}});
const ready={platform:'windows',scope:'windows-dev',identity:'OS_PIPE',dispatchable:false,
  acceptsDevelopmentJobs:true,project:{version:2},taskGrant:{sessionId:'a'.repeat(32),generation:2}};
const cold={Phase:'RECOVERED',PersistentRuntime:true,Invocation:'1'.repeat(32),ObservedAt:new Date().toISOString(),
  G1:'PASS',G3:'PASS',Power:'Off',Adapter:'Stopped',Controller:'Stopped'};
const boot={...cold,Phase:'BOOTING',Invocation:'2'.repeat(32)};
const hot={...boot,Phase:'READY',Generation:2,SessionId:ready.taskGrant.sessionId};

async function exercise(phases,expectedStarts,code,status=ready){
  let starts=0,time=0;
  const task=wakeWindows(async()=>{
    if(status instanceof Error)throw status;
    return status;
  },{direct:true,now:()=>time,limit:3000,pause:async ms=>{time+=ms},
     lifecycle:async()=>phases.length>1?phases.shift():phases[0],start:async()=>{starts++}});
  if(code)await assert.rejects(task,{code});
  else assert.equal(await task,ready);
  assert.equal(starts,expectedStarts);
}
await exercise([cold,cold,boot,hot],1);
await exercise([hot],0);
await exercise([boot,boot,hot],0);
await exercise([boot],0,'WINDOWS_WAKE_DEADLINE');
await exercise([boot,cold],0,'WINDOWS_LIFECYCLE_FENCED');
await exercise([cold],1,'WINDOWS_WAKE_DEADLINE');
for(const phase of [null,{}, {...cold,G3:'UNRESOLVED'}, {...cold,Power:'Running'}, {...cold,Continued:true},
    ...['BLOCKED','MAINTENANCE','OFF','RESET_DONE','UNKNOWN'].map(Phase=>({...cold,Phase}))]){
  await exercise([phase],0,'WINDOWS_LIFECYCLE_FENCED');
}
for(const Phase of ['RECOVERY_PENDING','RECOVERING']){
  await exercise([{...cold,Phase}],0,'WINDOWS_RUNTIME_RECOVERY_PENDING');
}
for(const code of ['SCM_NOT_RUNNING','ACCESS_DENIED','SCM_STATUS_UNAVAILABLE','NO_SERVER']){
  await exercise([hot],0,code,fail(code));
}
await exercise([hot],0,'WINDOWS_SESSION_STALE',{...ready,taskGrant:{...ready.taskGrant,generation:1}});
await exercise([hot],0,'SERVICE_SCOPE',{...ready,identity:'wrong'});
await exercise([hot],0,'ADMIN_PAUSED',{...ready,runtimeBlock:'ADMIN_PAUSED'});
await exercise([hot],0,'WINDOWS_SESSION_OCCUPIED',{...ready,activeJobId:'busy',acceptsDevelopmentJobs:false});
console.log('PASS Windows direct wake, no duplicate start, blocked, recovery, maintenance, SCM, scope, grant');

const linux='linux/image/Controller/src/';
const demand=section(linux+'dev-demand.mjs.in','export async function wake(','// Called only');
const wake=runInNewContext(demand+'\nwake',{failure:fail,requireOwnerEnabled:()=>{},checkRole:()=>{}});
const admission={platform:'linux',scope:'linux-dev',dispatchable:false,identity:'OS_PIPE',acceptsDevelopmentJobs:true};
let starts=0,time=0;
const steps=[4,3,1,2,4];
const result=await wake('linux','submit',async()=>({...admission,idleExiting:!starts}),{
  now:()=>time,pause:async ms=>{time+=ms},limit:5000,start:async()=>{starts++},
  query:async()=>({state:steps.shift(),exit:0})});
assert.equal(starts,1);assert.equal(steps.length,0);assert(!result.idleExiting);
for(const currentBlock of ['ADMIN_PAUSED','GRANT_REVOKED','RECOVERY_PENDING']){
  await assert.rejects(wake('linux','submit',async()=>({...admission,state:'BLOCKED',currentBlock,acceptsDevelopmentJobs:false}),
    {now:()=>0,pause:assert.fail,query:async()=>({state:4}),start:assert.fail}),{code:currentBlock});
}
const file=linux+'dev-service.mjs.in';
const idle=section(file,'  rpc.onIdle=','  async function start()');
const handle=section(file,'  function handle(op,p,sid)','  return {scope,clientSid,instanceId,begin:');
const candidate=section(linux+'dev-demand.mjs.in','export function idleCandidate');
function lab(){
  let now=0,stops=0,busy=false,accepted=0;
  const view={node:{power:'OFF',eligibility:'CLOSED'},queued:[],slot:null};
  const rpc={status:()=>({stage:'OFF'}),block:assert.fail};
  const context={maintenance:false,
    rpc,guard:()=>{},turn:()=>'OK',domain:null,ownerEnabled:()=>true,guiHold:()=>false,current:()=>true,connected:true,stopping:false,
    store:{inspect:()=>view},projects:{busy:()=>busy,pendingSession:()=>false,local:()=>{accepted++;return {}}},
    clientSid:'owner',statusOf:()=>({acceptsDevelopmentJobs:true}),admissionBlock:()=>null,
    scope:'linux-dev',role:'linux',installation:{},B:{},resources:{},languages:[],toolPolicy:{},instanceId:'test',
    pin:{controllerEpoch:3},grantView:()=>({}),permit:{idleSeconds:90},lastAdapter:0,lastPower:'OFF',powerAt:0,
    life:{},scheduler:{recovery:{}},performance:{now:()=>now},audit:()=>{},unpackLocal:x=>x,
    power:async()=> 'OFF',stopSelf:()=>{stops++},need:(ok,code)=>{if(!ok)throw fail(code)}
  };
  const call=runInNewContext('let lastActivity=0,lastClient=0,idleExiting=false,shutdown=false,released=false,reserved=true;\n'+
    candidate+'\n'+idle+'\n'+handle+'\nhandle',context);
  return {idle:rpc.onIdle,view,now:n=>{now=n},busy:b=>{busy=b},stops:()=>stops,accepted:()=>accepted,
    status:()=>call('nodeStatus',{},'owner'),project:action=>call('project',{data:{action}},'owner')};
}
const a=lab();
for(let i=1000;i<90000;i+=1000){a.now(i);a.status();await a.idle();assert.equal(a.stops(),0)}
a.now(90000);a.status();await a.idle();assert.equal(a.stops(),1);
assert.throws(()=>a.project('begin'),{code:'SESSION_CLOSING'});assert.equal(a.accepted(),0);
for(const action of ['begin','put','get','release']){
  const b=lab();b.now(90000);
  const retiring=b.idle();b.project(action);await retiring;
  assert.equal(b.stops(),0);assert.equal(b.accepted(),1);
  b.now(179999);await b.idle();assert.equal(b.stops(),0);
  b.now(180000);await b.idle();assert.equal(b.stops(),1);
}
for(const change of [b=>b.busy(true),b=>b.view.slot={},b=>b.view.queued.push(1)]){
  const b=lab();b.now(90000);const retiring=b.idle();change(b);await retiring;assert.equal(b.stops(),0);
}
console.log('PASS Linux shutdown/start handoff, 90 status reads, late admission, upload/download/release, busy/slot/queue');

// No OS calls. An old successful G3 must never hide a new invocation.
const snapshot=runInNewContext(section('windows/image/src/windows-demand.mjs.in',
  'export async function retirementSnapshot','async function start()')+'\nretirementSnapshot');
const expected={accepted:50000,jobId:'job',invocation:cold.Invocation,sessionId:'a'.repeat(32),generation:2};
const retired={...cold,Dispatchable:false,Generation:2,SessionId:expected.sessionId,JobId:'job',
  RequestedAt:new Date(30000).toISOString(),ObservedAt:new Date(60000).toISOString(),Verdict:'PASSED'};
const io={now:()=>70000,lifecycle:async()=>retired,facts:async()=>({ready:true,result:0,start:29000})};
assert.equal(await snapshot(retired,expected,io),'RETIRED');
for(const change of [{JobId:'other'},{Generation:3},{SessionId:'other'},{Invocation:'other'},
  {Phase:'RECOVERING'},{Phase:'BLOCKED'},{Verdict:'INDETERMINATE'},{G3:'UNRESOLVED'},{Power:'Running'}]){
  const stale={...retired,...change};
  assert.equal(await snapshot(stale,expected,{...io,lifecycle:async()=>stale}),'UNKNOWN');
}
for(const change of [{now:()=>500000},{facts:async()=>{throw Error('ACCESS_DENIED')}},
  {facts:async()=>({ready:false,result:0,start:29000})},{facts:async()=>({ready:true,result:0,start:65000})},
  {lifecycle:async()=>boot}]){
  assert.equal(await snapshot(retired,expected,{...io,...change}),'UNKNOWN');
}
console.log('PASS bound Windows retirement, stale/other job, recovery, task or service conflict, failed reread');

const g3={Phase:'RECOVERING',VmId:'fixture',Invocation:cold.Invocation,PersistentRuntime:true,
  Dispatchable:false,Generation:2,SessionId:expected.sessionId,JobId:'job',Verdict:'PASSED',
  RequestedAt:retired.RequestedAt,ObservedAt:retired.ObservedAt};
let calls=0;
const progress=(last,current=last,now=70000)=>snapshot(last,expected,{
  now:()=>now,facts:()=>{calls++;throw Error('unexpected final query')},lifecycle:async()=>current});
assert.equal(await progress(g3),'RETIRING');
for(const patch of [{Phase:'RECOVERY_PENDING'},{Phase:'BLOCKED'},{Phase:'RECOVERED'},
  {Generation:3},{Invocation:'b'.repeat(32)},{SessionId:'c'.repeat(32)},{JobId:'old'},{JobId:null},
  {Reason:'WINDOWS_RUNTIME_FAILURE',Attempt:1},{Continued:true},{G3:'PASS'},{Power:'Off'},
  {Verdict:'INDETERMINATE'},{Dispatchable:true},{PersistentRuntime:false},{ObservedAt:null}]){
  assert.equal(await progress({...g3,...patch}),'UNKNOWN');
}
const {VmId,...missing}=g3;
assert.equal(await progress(missing),'UNKNOWN');
assert.equal(await progress(g3,retired),'UNKNOWN');
assert.equal(await progress(g3,g3,500000),'UNKNOWN');
assert.equal(calls,0);
console.log('PASS normal G3 progress only; missing, stale, conflicting, blocked and recovery stay UNKNOWN');
