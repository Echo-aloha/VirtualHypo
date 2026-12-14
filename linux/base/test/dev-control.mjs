// Ordinary-account regression. No registry, real pipes, VMs, clients or guest processes.
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {authorize,scope,installation,dbId,observe,canPowerOff,statusOf} from '../src/dev-policy.mjs';
import {target,storeId,deploymentId,admit,limits,packLocal} from '../src/e-profile.mjs';
import {openController} from '../src/service-core.mjs';
import {file} from './b1-fixture.mjs';
import {digest} from '../src/task-model.mjs';
import {openDevelopment} from '../src/dev-service.mjs';
const sid='S-1-5-21-11-22-33-1001';
const p={owner:sid,scope,id:id(),installation,dbId,storeId,vmId:target.vmId,nodeId:target.nodeId,
  deploymentId,configGeneration:2,revision:1,issued:100,expires:3600100,profile:limits.profile,
  production:false,idleSeconds:90,historyDigest:digest('mock')};
assert.equal(authorize(p,sid,101),p);
for(const x of [{vmId:id()},{owner:'S-1-5-18'},{revision:0},{scope:'production'},{profile:'other'},
  {production:true},{issued:102},{expires:101},{idleSeconds:1},{expires:1e12},{admin:true},{storeId:id()}])
  assert.throws(()=>authorize({...p,...x},sid,101));
assert.throws(()=>authorize(p,sid,p.expires),/GRANT_EXPIRED/);
assert.throws(()=>authorize(p,sid,p.expires+10),/GRANT_EXPIRED/);
assert.throws(()=>openDevelopment('linux'),/SERVICE_ONLY/);
const task={idempotencyKey:'dev:'+id(),platform:'linux',entrypoint:'hello.py',timeoutSeconds:10,arguments:['你好'],artifacts:[]};
const value={task,files:[file('hello.py','small text')]};
const a=admit(target,value);
assert.notEqual(a.requestDigest,admit(target,{...value,files:[file('hello.py','other text')]}).requestDigest);
for(const t of [{platform:'windows'},{profile:'online'},{vmId:id()},{entrypoint:'x.sh'},{timeoutSeconds:61},
  {arguments:['长'.repeat(70)]},{idempotencyKey:null},{artifacts:['../x']},{source:'X'}])
  assert.throws(()=>admit(target,{...value,task:{...task,...t}}));
const view={slot:null,queued:[],node:{eligibility:'CLOSED'}};
const health={active:null,zero:true,workEmpty:true,writerConfirmed:true,fenced:false};
assert.ok(canPowerOff(view,health));
for(const x of [{slot:{}},{node:{eligibility:'QUARANTINED'}},{queued:['job']}])assert.ok(!canPowerOff({...view,...x},health));
for(const x of [{zero:false},{active:id()},{fenced:true},{workEmpty:false},{writerConfirmed:false}])
  assert.ok(!canPowerOff(view,{...health,...x}));
const status=(v=view,reason=null,stopping=false)=>statusOf(v,{ready:true,phase:'CONTROL_READY'},{},{attempts:1,reason:'MAINTENANCE_REQUIRED'},reason,stopping);
assert.equal(status().currentBlock,null);
assert.equal(status().recovery.historyReason,'MAINTENANCE_REQUIRED');
assert.ok(status().acceptsDevelopmentJobs && !status().dispatchable);
assert.ok(!status(view,'GRANT_REVOKED').acceptsDevelopmentJobs && !status(view,null,true).acceptsDevelopmentJobs);
const held={...view,node:{eligibility:'QUARANTINED',reason:'UNCONFIRMED'},slot:{attemptId:id()}};
assert.ok(!status(held).acceptsDevelopmentJobs);
const job={phase:'QUEUED',verdict:'PENDING'};
let t=0;
const obs=await observe(()=>job,()=>status(),2,()=>t,ms=>{t+=ms;});
assert.equal(obs.observation,'OBSERVATION_DEADLINE');assert.equal(obs.job.verdict,'PENDING');
assert.equal((await observe(()=>job,()=>status(held),2)).observation,'BLOCKED');
let delivered=0;
const controller=openController('a2','linux',null,{scope,instanceId:id(),clientSid:sid,handle(){delivered++;return status();}});
function submit(who,payload){
  return controller.handle(Buffer.from(JSON.stringify({version:'3.0',requestId:id(),platform:'linux',op:'submit',
    deadlineUtc:Date.now()+3000,payload})),who);
}
const payload={scope,data:packLocal(value)};
assert.equal(submit(sid,payload).data.environment,scope);
assert.ok(!submit('S-1-5-18',payload).ok && !submit(sid,{...payload,scope:'e1'}).ok &&
  !submit(sid,{...payload,command:'unsupported'}).ok);
assert.equal(delivered,1);
console.log('DEV_CONTROL_PASS scope owner deadlines replay offline input status idle observation wire');
