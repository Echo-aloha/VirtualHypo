// Host control contracts only. No service, VM, Python process or privileged adapter.
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {admit,packLocal,unpackLocal,target,storeId} from '../src/e-profile.mjs';
import {initialize} from '../deploy/initialize.mjs';
import {Authority,files} from '../src/service-storage.mjs';
import {TaskStore} from '../src/task-store.mjs';
import {file,request,observation,peer,result,receipt} from './b1-fixture.mjs';
import {openController} from '../src/service-core.mjs';
import {RecoveryManager} from '../src/recovery-manager.mjs';
const lab=fs.realpathSync(process.cwd());
assert.equal(path.basename(lab),'B1-verify');
assert.equal(path.basename(path.dirname(lab)),'test-output');
const pin={nodeId:target.nodeId,vmId:target.vmId,controllerEpoch:10,controllerInstanceId:id(),
  deploymentId:id(),serviceId:id(),configGeneration:2};
const task={...request(),timeoutSeconds:10};
const value={task,files:[file()]};
assert.deepEqual(unpackLocal(packLocal(value)),value);
assert.throws(()=>unpackLocal('e30= '));
assert.throws(()=>unpackLocal(Buffer.from('{"task":1,"task":2}').toString('base64')));
assert.equal(admit(pin,value).request.profile,'linux-python-offline');
for(const patch of [{timeoutSeconds:61},{env:{}},{arguments:['a'.repeat(129)]},{arguments:Array(9).fill('a')},
  {artifacts:['a','b','c']},{artifacts:['a','a/b']},{artifacts:['中文']},{sid:'S-1-0-0'}]){
  assert.throws(()=>admit(pin,{...value,task:{...task,...patch}}));
}
for(const files of [[file('main.py','a'.repeat(3073))],[file(),file('目录/a')],
  [file('main.py','A'.repeat(3072)),file('more','b'.repeat(1025))]]){
  assert.throws(()=>admit(pin,{...value,files}));
}
assert.throws(()=>admit(pin,{task:{...task,arguments:Array(8).fill('\x01'.repeat(128))},
  files:[file('main.py','A'.repeat(3072)),file('more','B'.repeat(1024))]}),/REQUEST_BUDGET/);
const sid='S-1-5-21-11-22-33-1001',other='S-1-5-21-11-22-33-1002';
const root=fs.mkdtempSync(path.join(lab,'run-e1-'));
for(const n of ['state','config'])fs.mkdirSync(path.join(root,'linux',n),{recursive:true});
initialize(root,'linux',{controllerEpoch:19,deployment:target,storeId,highWater:69});
const {config,anchor}=files(root,'linux');
const cfg=JSON.parse(fs.readFileSync(config));
let journal,s;
function open(){
  journal=new Authority(cfg,anchor);
  s=new TaskStore({...cfg,root,owner:journal.owner,checkpoint:journal.checkpoint,journal},x=>x);
}
function close(){s.close();journal.close();}
const submit=key=>s.submit(sid,{...task,idempotencyKey:key},value.files);
function intent(){
  s.observeLinux(observation);
  const c=s.claim();s.prepare(c);return s.intent(c,peer());
}
try{
  open();
  assert.equal(s.takeover(),'RECHECK');
  assert.equal(journal.owner.controllerEpoch,20);
  const job=submit('ok');
  assert.equal(submit('ok'),job);
  assert.throws(()=>s.submit(sid,{...task,idempotencyKey:'ok',timeoutSeconds:11},value.files),/CONFLICT/);
  assert.throws(()=>s.get(other,job),/NOT_FOUND/);
  assert.throws(()=>s.observeFixture(observation),/FIXTURE_DISABLED/);
  const {token,binding}=intent();
  s.running(token);s.result(token,result(binding));
  const clean=s.cleanupIntent(token);
  const proof=receipt(binding,clean,{source:'LINUX_CGROUP_V2'});
  close();open();
  const ops=[];
  await new RecoveryManager(s,async(op)=>{ops.push(op);return {status:'PRESENT',body:proof};}).startup();
  assert.deepEqual(ops,['queryCleanupReceipt']);
  assert.equal(s.get(sid,job).job.verdict,'PASSED');
  assert.equal(s.inspect().slot,null);
  const job2=submit('second'),queued=submit('queued');
  const attempt=intent();
  s.result(attempt.token,result(attempt.binding));
  const c=s.cleanupIntent(attempt.token);
  assert.throws(()=>s.receipt(attempt.token,receipt(attempt.binding,c)),/INVALID_RECEIPT/);
  assert.equal(s.inspect().node.eligibility,'QUARANTINED');
  assert.equal(s.inspect().active.jobId,job2);
  assert.equal(s.claim(),null);
  assert.equal(s.get(sid,queued).job.phase,'QUEUED');
  s.exhaust(attempt.token);
  close();open();
  assert.equal(s.takeover(),'MAINTENANCE_REQUIRED');
  assert.equal(s.inspect().active.verdict,'INDETERMINATE');
  assert.equal(s.cancel(sid,job2).verdict,'INDETERMINATE');
  assert.equal(s.get(sid,job).job.verdict,'PASSED');
  const core=openController('a2','linux',null,{scope:'e1',clientSid:sid,instanceId:id(),handle:()=>({state:'CLOSED'})});
  const send=(who,payload)=>core.handle(Buffer.from(JSON.stringify({version:'3.0',op:'nodeStatus',
    requestId:id(),platform:'linux',deadlineUtc:Date.now()+3000,payload})),who);
  assert.equal(send(sid,{scope:'e1'}).ok,true);
  assert.equal(send(sid,{scope:'e1',sid}).ok,false);
  assert.equal(send(other,{scope:'e1'}).ok,false);
  assert.equal(send('S-1-0-0',{scope:'e1'}).ok,false);
  console.log('E1_CONTROL_CONTRACT_PASS profile ipc authority historic-receipt quarantine immutable');
}finally{close();}
