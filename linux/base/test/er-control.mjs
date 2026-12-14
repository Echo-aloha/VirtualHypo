// Ordinary control-layer fixtures only. Never connect to SCM, an adapter or a guest.
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {target,storeId} from '../src/e-profile.mjs';
import {initialize} from '../deploy/initialize.mjs';
import {Authority,files} from '../src/service-storage.mjs';
import {TaskStore} from '../src/task-store.mjs';
import {digest,checkResult} from '../src/task-model.mjs';
import {file,request,observation,peer,result,receipt} from './b1-fixture.mjs';
import {lifecycle,requireRunning} from '../src/er-lifecycle.mjs';
import {Scheduler} from '../src/scheduler.mjs';
import {verifyCapture} from '../deploy/er-maintenance.mjs';
import {reviewPlan} from '../deploy/er-plan.mjs';

const lab=fs.realpathSync(process.cwd());
assert.equal(path.basename(lab),'B1-verify');
assert.equal(path.basename(path.dirname(lab)),'test-output');
assert.throws(()=>verifyCapture(()=>Buffer.from('invalid')));
const jobs=reviewPlan(fs.readFileSync(new URL('../guest/e-workload.py',import.meta.url)));
assert.equal(new Set(jobs.map(j=>j.requestDigest)).size,4);
assert.throws(()=>reviewPlan(Buffer.alloc(0)));
await assert.rejects(requireRunning('linux',async()=>({stdout:' STATE : 2 START_PENDING'})),/SCM_NOT_RUNNING/);
await assert.rejects(requireRunning('linux',async()=>{throw Error();}),/UNAVAILABLE/);
await requireRunning('windows',async(_bin,args)=>{
  assert.deepEqual(args,['query','VirtualHypoV3-A2-Windows']);
  return {stdout:' STATE : 4  RUNNING\r\n'};
});
let failed;
const bad=lifecycle({start(){throw Error('AUTHORITY');}},()=>{},e=>{failed=e;});
await bad.begin();
assert.equal(failed.message,'AUTHORITY');
assert.equal(bad.ready,false);
const sid='S-1-5-21-11-22-33-1001',admin={},root=fs.mkdtempSync(path.join(lab,'run-er-'));
for(const n of ['state','config'])fs.mkdirSync(path.join(root,'linux',n),{recursive:true});
initialize(root,'linux',{controllerEpoch:19,deployment:target,storeId,highWater:69});
const {config,anchor}=files(root,'linux'),cfg=JSON.parse(fs.readFileSync(config));
let journal,s,cap;
function open(){
  journal=new Authority(cfg,anchor);
  s=new TaskStore({...cfg,root,owner:journal.owner,checkpoint:journal.checkpoint,journal},
    c=>c===admin || c===sid?sid:null,c=>c===admin?cap:false);
}
function close(){s.close();journal.close();}
const errors=[],logs=[];
let calls=0;
const rpc=Object.assign(async()=>{calls++;throw Error('NO_DISPATCH');},{
  live:true,budget:{tries:5,recovery:410},progress:(...args)=>logs.push(args),
  reconnect:async()=>{throw Object.assign(Error('adapter'),{code:'ADAPTER_OFFLINE'});}
});
const fatal=e=>errors.push(e);
open();
try{
  assert.throws(()=>new Authority(cfg,anchor),/locked|busy/i);
  for(let i=0;i<2;i++){
    const loop=new Scheduler(s,rpc);
    const life=lifecycle(loop,e=>logs.push(e.phase),fatal);
    await life.begin();
    assert.ok(life.ready);
    await life.close();
    if(!i){close();open();}
  }
  const jobId=s.submit(sid,request(),[file()]);
  const queued=s.submit(sid,request('linux','queued'),[file()]);
  s.observeLinux(observation);
  const c=s.claim();s.prepare(c);
  const {binding:b}=s.intent(c,peer());
  close();open();
  const scheduler=new Scheduler(s,rpc,undefined,()=>life.ready);
  const life=lifecycle(scheduler,e=>logs.push(e.phase),fatal);
  const starting=life.begin();
  await wait(30);
  assert.equal(life.phase,'RECOVERING');
  assert.ok(!life.ready && s.inspect().slot && s.get(sid,queued).job.phase==='QUEUED');
  await starting;
  assert.ok(logs.some(x=>x[1]==='ADAPTER_OFFLINE'));
  assert.equal(scheduler.recovery.report.reason,'RECONCILIATION_EXHAUSTED');
  await life.close();
  assert.deepEqual(errors,[]);
  assert.equal(calls,0);
  const before=s.get(sid,jobId).job;
  assert.equal(before.verdict,'INDETERMINATE');
  assert.equal(before.cleanup,'PENDING');
  close();open();
  assert.equal(s.takeover(),'MAINTENANCE_REQUIRED');
  const r=result(b),v=checkResult(r,['out.txt']);
  cap={action:'LATE_LINUX_CLEANUP',writer:journal.owner,maintenanceId:id(),dbId:cfg.dbId,
    jobId,attemptId:b.attemptId,bootId:b.bootId,expires:Date.now()+60000,writerConfirmed:true,
    previousWriterRejected:true,captureDigest:digest('fixture'),bindingDigest:digest(b),durable:true,
    noGuestIntent:true,zero:true,workspaceVerified:true,starts:1,decisions:1,originalRequest:id(),
    launchDigest:digest('launch'),result:r,resultDigest:v.resultDigest,manifestDigest:v.manifestDigest};
  assert.throws(()=>s.beginLateCleanup(sid),/MAINTENANCE_DENIED/);
  for(const change of [{attemptId:id()},{previousWriterRejected:false},{durable:false},
    {bindingDigest:digest('wrong')},{starts:2},{workspaceVerified:false},{noGuestIntent:false}]){
    const original=cap;cap={...cap,...change};
    assert.throws(()=>s.beginLateCleanup(admin),/MAINTENANCE/);
    cap=original;
  }
  const intent=s.beginLateCleanup(admin);
  assert.throws(()=>s.beginLateCleanup(admin),/MAINTENANCE_INSPECT/);
  const proof=receipt(b,intent,{source:'LINUX_CGROUP_V2'});
  Object.assign(cap,{receipt:proof,receiptDigest:digest(proof),receiptReadback:true,
    observedAt:Date.now(),workEmpty:false,active:null,pendingEffects:false,reconciled:true});
  assert.throws(()=>s.completeLateCleanup(admin),/NOT_IDLE/);
  cap.workEmpty=true;cap.receiptDigest=digest('wrong');
  assert.throws(()=>s.completeLateCleanup(admin),/MAINTENANCE_EVIDENCE/);
  assert.equal(s.inspect().slot.attemptId,b.attemptId);
  cap.receiptDigest=digest(proof);
  assert.equal(s.completeLateCleanup(admin).dispatchable,false);
  assert.deepEqual(s.get(sid,jobId).job,before);
  assert.equal(s.inspect().slot,null);
  assert.equal(s.inspect().node.eligibility,'CLOSED');
  assert.equal(s.claim(),null);
  assert.throws(()=>s.completeLateCleanup(admin),/MAINTENANCE_CONFLICT/);
  close();open();
  assert.equal(s.takeover(),'RECHECK');
  assert.deepEqual(s.get(sid,jobId).job,before);
  assert.equal(s.get(sid,queued).job.phase,'QUEUED');
  close();open();
  const denied=new Scheduler(s,rpc,undefined,()=>false);
  await denied.start(fatal);await wait(30);await denied.stop();
  assert.equal(calls,0);
  assert.deepEqual(errors,[]);
  console.log('ER_CONTROL_PASS ready restart auth contention timeout offline no-consumption immutable late-maintenance');
}finally{close();}
