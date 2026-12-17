// Host-only. Real Controller lifecycle, scheduler loop and transport with
// synthetic service, equipment, clocks, stores and authenticated peer replies.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {setImmediate as turn} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {requireThat as need,uuid,digest,positive,shape} from '../../linux/image/Controller/src/task-model.mjs';
const source=f=>fs.readFileSync(new URL('../../linux/image/Controller/src/'+f,import.meta.url),'utf8');
function cut(s,a,b){
 const i=s.indexOf(a),j=b?s.indexOf(b,i):s.length;
 assert(i>=0&&j>i,a);
 return s.slice(i,j).replaceAll('export ','');
}
const installed=source('dev-service.mjs.in');
const demand=source('dev-demand.mjs.in'),policy=source('dev-policy.mjs.in');
function build(names,text){
 return Function(...Object.keys(names),'"use strict";\n'+text)(...Object.values(names));
}
const common=cut(source('scheduler.mjs'),'const preflight')+
 cut(source('er-lifecycle.mjs.in'),'export function lifecycle')+
 cut(demand,'export async function prepareAdapter','async function launchAdapter')+
 cut(demand,'export function idleCandidate')+
 cut(policy,'export function grantView','export async function observe')+
 cut(policy,'export function canPowerOff')+
 cut(source('e-transport.mjs.in'),'export function linuxTransport')+
 cut(source('handoff.mjs.in'),'function archived(');
function domainEntry(expected,bad={},replayDenied=true){
 const live={...expected,...bad},reg={...expected.domain,revision:2,file:'disk',pair:digest('pair'),chain:digest('chain'),floorEpoch:80,initialHigh:377};
 const attest={release:reg.release,oldDomainsBlocked:true,keysIndependent:true,replayDenied,policyDecisionTest:true,maintenance:true,
   epoch:expected.epoch,controller:expected.instanceId,boot:expected.transport.guestBoot,agent:expected.transport.guestAgent,observedAt:Date.now()};
 const domain=source('linux-domain.mjs');
 const entry=process.argv[4]?fs.readFileSync(process.argv[4],'utf8'):null;
 // Optional external test input must match its independently supplied SHA-256.
 if(entry){assert.match(process.argv[5]??'',/^[a-f0-9]{64}$/);assert.equal(createHash('sha256').update(entry).digest('hex'),process.argv[5]);}
 const test=entry?cut(entry,"assert.equal(live.identity","const pub=readFileSync"):"assert.equal(live.transport.blocked,null); assert.equal(attest.replayDenied,true);const ready=readyDomain(reg,{storeId:reg.storeId,release:reg.release,permitId:reg.permitId,file:reg.file,pair:reg.pair,chain:reg.chain,observedAt:Date.now(),boot:attest.boot,agent:attest.agent,epoch:attest.epoch,writer:attest.controller,high:reg.initialHigh,r1:true,adapter:true,guest:true,maintenance:true,oldKeysDenied:true,oldDomainDenied:true,spentDenied:true,revokedDenied:true,expiredDenied:true,paused:true,dispatchable:false});openDomain(reg,ready,live,digest(ready));";
 return build({assert,positive,shape,digest,uuid,reg,attest,live,safe:need},cut(domain,'export function readyDomain','export function registrationFrom')+
   cut(domain,'export function openDomain','export function openReceipt')+test+'\nreturn ready');
}
const report=[];
async function run(scenario,svc=installed){
 const id=randomUUID(),boot=randomUUID(),agent=randomUUID(),vmId=randomUUID();
 const pin={controllerInstanceId:id,controllerEpoch:81},domain={vmId,deploymentId:randomUUID(),release:'c'.repeat(64),storeId:randomUUID(),permitId:randomUUID()};
 const policy={enabled:false,revision:'a'.repeat(32)};
 const tag=['VH3_OWNER_OPEN',vmId,domain.release,81,policy.revision].join(' ');
 const markers=new Map([['dev.gui-hold',tag],['dev.pause',tag+' paused']]);
 let power=['normal','first','off-recheck'].includes(scenario)?'OFF':'RUNNING',time=0,stopped=false,admissions=0,opens=0;
 if(scenario==='normal'){policy.enabled=true;markers.clear();markers.set('dev.open.json','{}')}
 if(scenario==='unmarked'||scenario==='off-recheck')markers.clear();
 if(scenario==='stale')markers.set('dev.gui-hold',tag.replace('81','80'));
 if(scenario==='revoke')markers.delete('dev.pause');
 if(scenario==='enabled')policy.enabled=true;
 if(scenario==='premature')markers.set('dev.open.json','{}');
 const log=[],gate=[],peer=[];
 const view={slot:null,queued:[],node:{power:'UNKNOWN',eligibility:'CLOSED'}};
 if(scenario==='slot')view.slot={jobId:id};
 if(scenario==='queue')view.queued=[id];
 const store={inspect:()=>view,observeLinux:o=>Object.assign(view.node,o),close(){}};
 const projects={session:randomUUID(),sid:'sid',boot:null,pendingSession:()=>scenario==='pending',
  busy:()=>false,sweep:()=>[],bindBoot:b=>projects.boot=b,close(){},local(){admissions++},
  db:{prepare:()=>({all:()=>scenario==='orphan'?[{job:null,meta:'{}'}]:[]})},
  endSession:p=>{assert.equal(p,'OFF');assert.equal(projects.boot,boot);return {jobs:0,uploads:0}}};
 const storage={sessionBoot:boot,sessionRows:scenario==='guest-busy'?1:0,incomplete:0,sealed:0,artifactBytes:0,warning:false};
 const identity={bootId:boot,agentInstanceId:scenario==='agent'?'wrong':agent};
 function handoff(role,op,token,link){
  assert.equal(role,'linux');assert.equal(token,'81.'+id);assert.equal(link,'81');gate.push(op);
  if(scenario==='conflict'&&op==='reserve'||scenario==='changed'&&op==='check'&&peer.length)throw Object.assign(Error('HANDOFF_FENCED'),{code:'HANDOFF_FENCED'});
  if(scenario==='busy'&&op==='reserve')return 'WAIT';
  return 'OK';
 }
 const env={need,uuid,digest,requireThat:need,randomUUID,path,pin,domain,projects,store,dir:'.',
  hash:b=>createHash('sha256').update(b).digest('hex'),marker:k=>markers.has(k),
  read:f=>Buffer.from(f==='tools'?'ok':markers.get(path.basename(f))??''),
  ownerPolicy:()=>scenario==='bad-policy'?null:policy,businessEnabled:()=>policy.enabled,ownerEnabled:()=>policy.enabled,
  check:()=>null,openReceipt:()=>{opens++},toolFile:'tools',toolBytes:Buffer.from('ok'),toolPolicy:{versions:{}},
  role:'linux',scope:'linux-dev',clientSid:'sid',instanceId:id,installation:{},B:{},limits:{},resources:{},languages:[],
  permit:{idleSeconds:90,type:'PERMANENT',revision:2},ref:{},prior:{controllerEpoch:80},target:{},budget:{rpc:1000,boot:45000},
  audit:e=>log.push(e),performance:{now:()=>time},pause:async ms=>{time+=ms},sleep:async()=>{},handoff,
  requireTurn:(...args)=>assert.equal(handoff(...args),'OK'),
  journal:{row:()=>({pending:scenario==='journal'?'yes':null}),close(){}},
  RecoveryManager:class{report={attempts:0};async startup(){}},
  fatal:e=>{throw e},stopSelf:()=>{stopped=true},closeSync(){},fd:0,
  send:async q=>{
   assert(['inspect','shutdown'].includes(q.op),q.op);
   if(q.op==='shutdown'){
    assert.equal(power,'RUNNING');assert.equal(peer.at(-1),'health');assert.equal(gate.at(-1),'closing');
    assert(!markers.has('dev.gui-hold')&&time>=90000);
    power='OFF';
   }
   return {ok:true,exclusive:true,offline:true,power,capacity:true,requestId:q.requestId};
  },
  openLinuxGuest:()=>async op=>{
   peer.push(op);
   if(op==='hello')return {currentSession:identity,cgroupV2:true,selftest:{oldAgentMasked:true,c1Disabled:true,sudoCheck:'EXPLICIT_DENIAL'},
    writerConfirmed:true,active:null,zero:true,workEmpty:true,highWater:999};
   assert.equal(op,'health');
   if(scenario==='revision')policy.revision='d'.repeat(32);
   return {selftest:{storage},network:{offline:true},writerConfirmed:scenario!=='guest-failed',active:null,zero:true,workEmpty:true};
  }
 };
 if(svc===installed)delete env.ownerEnabled;
 const obj=build(env,common+cut(svc,'  let revoked=','  const toolFile=')+
   cut(svc,'  const lease=','  return {scope,clientSid,instanceId,begin:life.begin')+
   cut(svc,'export async function bindRunning')+'\nreturn {life,scheduler,handle,rpc,ready:()=>connected,close(){clearInterval(closingTimer)}}');
 const status=()=>obj.handle('nodeStatus',{},'sid');
 const advance=async ms=>{time+=ms;obj.scheduler.wake();await turn()};
 try{
  await obj.life.begin();await turn();
  const before=status();
  if(scenario==='normal'){
    assert(obj.ready()&&before.acceptsDevelopmentJobs);assert.deepEqual(peer,[]);
  }else if(scenario==='off-recheck'){
    assert(obj.ready()&&!before.acceptsDevelopmentJobs);
    await advance(500);await advance(500);
    assert(stopped&&!peer.length&&view.node.power==='OFF');
    assert.deepEqual(gate,['reserve','stop']);
  }else if(scenario==='first'){
    power='RUNNING';await advance(92000);
    assert(!status().transport.guestBoot&&!status().transport.guestAgent);
  }else if(scenario==='approved'){
    assert(obj.ready()&&before.ownerMaintenance&&before.grantState==='PAUSED');
    assert.equal(before.transport.guestBoot,boot);assert.equal(before.transport.guestAgent,agent);
    assert.equal(before.transport.blocked,null);assert.deepEqual(peer,['hello','health']);
    assert.equal(before.currentBlock,'ADMIN_PAUSED');
    // The service's nodeStatus is returned by the OS pipe adapter. Only mock
    // the authenticated envelope and the maintenance peer, never a signer.
    const live={...before,identity:'OS_PIPE'};
    const entered=domainEntry(live);
    assert.equal(entered.epoch,pin.controllerEpoch);
    for(const bad of [{currentBlock:'OWNER_DISABLED'},{queue:1},{occupied:true},{epoch:80},{instanceId:randomUUID()},
      {transport:{...live.transport,blocked:'HANDOFF_RECONCILE'}},{transport:{...live.transport,guestAgent:randomUUID()}}])
      assert.throws(()=>domainEntry(live,bad));
    assert.throws(()=>domainEntry(live,{},false));
    await advance(93000);assert.equal(power,'RUNNING');assert.equal(stopped,false);
    markers.set('dev.open.json','{}');markers.delete('dev.pause');
    assert.equal(status().grantState,'ACTIVE');assert.equal(opens,1);
    for(const toggle of [false,true]){
     policy.enabled=toggle;assert.equal(status().acceptsDevelopmentJobs,false);
     for(const op of ['project','submit','cancel'])assert.throws(()=>obj.handle(op,{},'sid'),e=>e.code==='ADMIN_PAUSED');
    }
    policy.enabled=false;markers.delete('dev.gui-hold');await advance(1);await advance(2);
    assert.equal(power,'OFF');assert(stopped);
    assert(log.some(x=>x.event==='SESSION_OFF'&&!x.jobs&&!x.uploads));
    assert.deepEqual(gate,['reserve','check','check','closing','stop']);
  }else{
    assert(!obj.ready()&&!before.acceptsDevelopmentJobs&&before.transport.blocked);
    if(scenario==='rc3')assert.equal(before.transport.blocked,'HANDOFF_RECONCILE');
    if(scenario==='busy')assert(time>=155000);
  }
  assert.equal(admissions,0);
  const row={scenario,gate,peer,instanceId:id,boot,agent,domain,before,after:status(),power,stopped,admissions,log};
  report.push(row);console.log('PASS',scenario,before.transport.blocked??before.controllerPhase,gate.length,power);
 }finally{obj.close();await obj.life.close()}
}
if(process.argv[3]){
 const prior=fs.readFileSync(process.argv[3],'utf8');
 await run('rc3',prior);await run('first',prior);
}
for(const scenario of ['normal','approved','off-recheck','unmarked','stale','revoke','premature','enabled','bad-policy','busy','conflict','changed','slot','queue','pending','journal','orphan','agent','guest-busy','guest-failed','revision'])await run(scenario);
if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(report,null,2));
