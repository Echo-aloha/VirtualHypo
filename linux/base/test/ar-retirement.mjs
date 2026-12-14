// Disposable storage only. No SCM, Adapter, task dispatch, or guest connection.
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {target,storeId} from '../src/e-profile.mjs';
import {initialize} from '../deploy/initialize.mjs';
import {Authority,files} from '../src/service-storage.mjs';
import {TaskStore} from '../src/task-store.mjs';
import {digest} from '../src/task-model.mjs';
import {file,request,observation,peer} from './b1-fixture.mjs';
const lab=fs.realpathSync(process.cwd());
assert.equal(path.basename(lab),'B1-verify');
assert.equal(path.basename(path.dirname(lab)),'test-output');
const sid='S-1-5-21-11-22-33-1001',admin={},root=fs.mkdtempSync(path.join(lab,'run-ar-'));
for(const n of ['state','config'])fs.mkdirSync(path.join(root,'linux',n),{recursive:true});
initialize(root,'linux',{controllerEpoch:12,deployment:target,storeId,highWater:125});
const {config,anchor}=files(root,'linux'),cfg=JSON.parse(fs.readFileSync(config));
let journal,s,cap;
function open(){
  journal=new Authority(cfg,anchor);
  s=new TaskStore({...cfg,root,owner:journal.owner,checkpoint:journal.checkpoint,journal},
    c=>c===admin || c===sid?sid:null,c=>c===admin?cap:false);
}
function close(){s.close();journal.close();}
function facts(){
  const db=new DatabaseSync(path.join(root,'linux','state','jobs.sqlite'),{readOnly:true});
  try{return db.prepare('SELECT * FROM jobs JOIN verdicts USING(jobId) ORDER BY jobs.seq').all();}
  finally{db.close();}
}
open();
try{
  assert.equal(s.takeover(),'RECHECK');
  for(let i=0;i<9;i++)s.cancel(sid,s.submit(sid,request('linux','prior'+i),[file()]));
  const prior=digest(facts());
  const jobId=s.submit(sid,request('linux','held'),[file()]);
  s.observeLinux(observation);
  const c=s.claim();s.prepare(c);
  const {binding:b,token}=s.intent(c,peer());
  s.uncertain(token);s.exhaust(token);
  const original=s.get(sid,jobId);
  const proof={kind:'AR_NO_START',dbId:cfg.dbId,claim:token.workerClaimId,operationId:id(),
    bindingDigest:digest(b),oldBoot:b.bootId,newBoot:id(),writerEpoch:14,originalRequest:id(),storeId,
    high:125,priorHigh:125,chainVerified:true,runIntents:1,auditRows:0,launchWitness:false,
    launchGateVerified:true,starts:0,workEmpty:true,zero:true,fenceIntact:true,historicalAbsent:11,
    hostResults:0,cleanupIntents:0,immutable:digest(facts()),hostCapture:digest(1),guestCapture:digest(2),
    pendingHash:digest(3),dbHash:digest(4),offlineCapture:digest(5),originalCapture:digest(6)};
  close();open();
  assert.equal(s.takeover(),'MAINTENANCE_REQUIRED');
  const base={count:9,immutable:prior}, noStart={jobId,bindingDigest:digest(b),proofDigest:digest(proof)};
  assert.throws(()=>s.developmentHistory(base));
  const ok={dbId:cfg.dbId,operationId:proof.operationId,action:'AR_NO_START',expires:Date.now()+60000,
    writer:journal.owner,jobId,attemptId:b.attemptId,bootId:b.bootId,bindingDigest:digest(b),
    proof,proofDigest:digest(proof),approvedDigest:digest(proof)};
  cap=ok;
  assert.throws(()=>s.retireUnstarted(sid));
  for(const mod of [{jobId:id()},{writer:{...journal.owner,controllerEpoch:13}},{approvedDigest:digest(0)},
    {operationId:id()},{attemptId:id()},{expires:1},{bootId:id()},{dbId:id()}]){
    cap={...ok,...mod};assert.throws(()=>s.retireUnstarted(admin));assert.ok(s.inspect().slot);
  }
  for(const mod of [{chainVerified:false},{launchWitness:true},{launchGateVerified:false},{high:124},
      {runIntents:2},{zero:false},{starts:1},{auditRows:1},{workEmpty:false},{fenceIntact:false},
      {hostResults:1},{cleanupIntents:1},{newBoot:b.bootId},{originalRequest:''},{claim:id()},
      {immutable:digest(0)},{historicalAbsent:0},{guestCapture:''}]){
    const bad={...proof,...mod};
    cap={...ok,proof:bad,approvedDigest:digest(bad),proofDigest:digest(bad)};
    assert.throws(()=>s.retireUnstarted(admin));assert.ok(s.inspect().slot);
  }
  cap=ok;
  assert.equal(s.retireUnstarted(admin).cleanup,'PENDING');
  assert.equal(s.inspect().node.eligibility,'CLOSED');
  assert.equal(s.inspect().slot,null);assert.equal(s.claim(),null);
  assert.equal(digest(facts()),proof.immutable);
  assert.deepEqual(s.get(sid,jobId).job,original.job);
  assert.equal(s.get(sid,jobId).receipt,null);
  assert.throws(()=>s.retireUnstarted(admin));
  close();open();
  assert.equal(s.takeover(),'RECHECK');
  for(const mod of [{jobId:id()},{proofDigest:digest(0)},{bindingDigest:digest(0)}])
    assert.throws(()=>s.developmentHistory({...base,noStart:{...noStart,...mod}}));
  assert.deepEqual(s.developmentHistory({...base,noStart}),[{binding:b,retired:digest(proof),high:125}]);
  assert.equal(s.submit(sid,request('linux','held'),[file()]),jobId);
  assert.equal(s.inspect().queued.length,0);
  console.log('AR retirement PASS: 27 denials, guarded release, unchanged facts, no receipt, replay and restart');
}finally{close();}
