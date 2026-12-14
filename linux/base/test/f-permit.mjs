import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {permanentRef,grantView,authorize,installation,dbId,scope,statusOf} from '../src/dev-policy.mjs';
import {deploymentId,storeId,target,limits,wireBudget} from '../src/e-profile.mjs';
const owner='S-1-5-21-11-22-33-1001',sha='a'.repeat(64);
const p={type:'PERMANENT',id:id(),owner,scope,installation,dbId,storeId,deploymentId,
  vmId:target.vmId,nodeId:target.nodeId,configGeneration:2,issued:100,expires:null,revision:2,
  profile:limits.profile,production:false,idleSeconds:90,historyDigest:'1'.repeat(64)};
const ref=permanentRef(p,owner,sha,sha,100);
assert.deepEqual(permanentRef(JSON.parse(JSON.stringify(p)),owner,sha,sha,Date.UTC(2055,0)),ref);
assert.deepEqual(Object.keys(ref).sort(),['id','revision','scope','sha256','type']);
for(const x of [{revision:1},{type:'unknown'},{issued:200},{expires:9999999999999},{expires:0},{expires:undefined},
  {production:true},{scope:'windows-dev'},{deploymentId:id()},{nodeId:id()},{storeId:id()},
  {configGeneration:3},{installation:id()},{vmId:id()},{owner:'S-1-5-18'},{dbId:id()},{profile:'production'}])
  assert.throws(()=>permanentRef({...p,...x},owner,sha,sha,101));
assert.throws(()=>permanentRef(p,owner,sha,'b'.repeat(64)));
const {type,...old}={...p,revision:1,expires:200};
assert.equal(authorize(old,owner,101),old);
assert.throws(()=>permanentRef(old,owner,sha,sha,101));
assert.throws(()=>authorize(old,owner,200),/GRANT_EXPIRED/);
for(const [code,state] of [[null,'ACTIVE'],['ADMIN_PAUSED','PAUSED'],['GRANT_REVOKED','REVOKED'],
  ['PERMIT_MISSING','MISSING'],['PERMIT_INVALID','INVALID'],['GRANT_EXPIRED','EXPIRED']]){
  assert.equal(grantView(p,code).grantState,state);
  const s=statusOf({node:{eligibility:'READY'},queued:[]},{ready:true},{},{reason:'PAST_FAULT'},code,false);
  assert.equal(s.acceptsDevelopmentJobs,!code);assert.equal(s.currentBlock,code);assert.equal(s.dispatchable,false);
}
const size=(n,r)=>wireBudget({}, {jobId:id()}, {body:'x'.repeat(n)},r).inner;
assert.ok(size(10,ref)>size(10));
assert.throws(()=>size(limits.request,ref));
console.log('PASS permanent + legacy exclusion + bindings + independent status + bounded wire');
