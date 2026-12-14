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
const lab=fs.realpathSync(process.cwd());
assert.equal(path.basename(lab),'B1-verify');
assert.equal(path.basename(path.dirname(lab)),'test-output');
const sid='S-1-5-21-11-22-33-1001',admin={},root=fs.mkdtempSync(path.join(lab,'run-er-'));
for(const n of ['state','config'])fs.mkdirSync(path.join(root,'linux',n),{recursive:true});
initialize(root,'linux',{controllerEpoch:8,deployment:target,storeId,highWater:69});
const {config,anchor}=files(root,'linux'),cfg=JSON.parse(fs.readFileSync(config));
let journal,s,cap;
function open(){
  journal=new Authority(cfg,anchor);
  s=new TaskStore({...cfg,root,owner:journal.owner,checkpoint:journal.checkpoint,journal},
    c=>c===admin || c===sid?sid:null,c=>c===admin?cap:false);
}
function close(){s.close();journal.close();}
import {cases,permits,workload,checked} from '../deploy/er3-plan.mjs';
import {createHash} from 'node:crypto';
import {admit} from '../src/e-profile.mjs';
assert.equal(new Set(permits.map(x=>x.requestDigest)).size,5);
for(const [i,{task,requestDigest}] of cases.entries()){
  assert.equal(admit(target,{task,files:[file('main.py',i?workload:checked)]}).requestDigest,requestDigest);
}
console.log(JSON.stringify({permits,input:createHash('sha256').update(checked).digest('hex')}));
open();
try{
  assert.equal(s.takeover(),'RECHECK');
  const jobId=s.submit(sid,cases[3].task,[file('main.py',workload)]);
  s.observeLinux(observation);
  const c=s.claim();s.prepare(c);
  const {binding:b,token}=s.intent(c,peer());
  const guard=s.submit(sid,cases[4].task,[file('main.py',workload)]);
  const resultBody=result(b,{files:[file('proof.txt')]});
  s.result(token,resultBody);
  const j=s.cleanupIntent(token);
  const r=receipt(b,j,{source:'LINUX_CGROUP_V2'});
  s.uncertain(token);s.exhaust(token);
  const original=s.get(sid,jobId).job;
  assert.equal(original.cleanup,'UNKNOWN');
  assert.equal(original.verdict,'INDETERMINATE');
  assert.ok(s.inspect().slot && !s.get(sid,guard).job.workerClaimId);
  s.cancel(sid,guard);
  close();open();
  assert.equal(s.takeover(),'MAINTENANCE_REQUIRED');
  assert.ok(s.pendingAttempt().job.jobId===jobId);
  cap={dbId:cfg.dbId,operationId:id(),action:'ER3_READBACK',expires:Date.now()+60000,epoch:10,
    attemptId:b.attemptId,jobId,bootId:b.bootId,cleanupOpId:r.cleanupOpId,receipt:r,receiptDigest:digest(r),empty:true,high:125};
  assert.throws(()=>s.releaseEr3(sid),/ER3_DENIED/);
  for(const mod of [{receiptDigest:digest('wrong')},{empty:false},{attemptId:id()},{bootId:id()},{dbId:id()},
      {epoch:9},{epoch:11},{high:124},{expires:1},{cleanupOpId:id()}]){
    const saved=cap;cap={...cap,...mod};
    assert.throws(()=>s.releaseEr3(admin));cap=saved;
    assert.ok(s.inspect().slot);
  }
  s.releaseEr3(admin);
  assert.deepEqual(s.get(sid,jobId).job,original);
  assert.ok(!s.inspect().slot && !s.inspect().queued.length && s.inspect().node.eligibility==='CLOSED');
  assert.throws(()=>s.releaseEr3(admin));
  console.log('ER3 PASS late proof, blocked guard, immutable verdict, no duplicate release');
}finally{close();}
