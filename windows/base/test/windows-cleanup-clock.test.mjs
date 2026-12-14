import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {requestWindowsCleanup} from '../src/windows-business.mjs';
import {checkWindowsReceipt} from '../src/task-model.mjs';

test('persistent finalize tolerates observed 8 ms guest lag without accepting a pre-intent receipt',async()=>{
  const binding={attemptId:randomUUID(),platform:'windows',bootId:randomUUID()};
  const intent={createdAt:Date.now(),attemptId:binding.attemptId,cleanupOpId:randomUUID(),
    resultDigest:'a'.repeat(64),manifestDigest:'b'.repeat(64)};
  const receipt=startedAt=>({receiptVersion:2,receiptId:intent.cleanupOpId,cleanupOpId:intent.cleanupOpId,
    resultDigest:intent.resultDigest,manifestDigest:intent.manifestDigest,targetBinding:binding,
    startedAt,endedAt:startedAt+4168,supervisorId:binding.attemptId,processesZero:true,
    workspaceRemoved:false,protectedRootVerified:true,success:true,error:null,source:'WINDOWS_JOB_OBJECT',
    taskContentsCleared:true,workVolumeRetained:true});
  const validate=r=>checkWindowsReceipt(r,intent,binding);
  assert.throws(()=>validate(receipt(intent.createdAt-8)),{code:'INVALID_RECEIPT'});
  let calls=0;
  const peer={finalize(target,left){
    calls++;
    assert.equal(target,binding);
    assert.ok(left>0&&left<4992);
    return receipt(Date.now()-8);
  }};
  const r=await requestWindowsCleanup(peer,binding,true,()=>intent.createdAt+5000-Date.now());
  validate(r);
  assert.throws(()=>validate({...r,resultDigest:'c'.repeat(64)}),{code:'INVALID_RECEIPT'});
  assert.throws(()=>validate({...r,taskContentsCleared:false}),{code:'INVALID_RECEIPT'});
  assert.throws(()=>validate({...r,startedAt:intent.createdAt-1}),{code:'INVALID_RECEIPT'});
  await assert.rejects(requestWindowsCleanup(peer,binding,true,()=>90),{code:'CLEANUP_DEADLINE'});
  let n=0;
  await assert.rejects(requestWindowsCleanup(peer,binding,true,()=>++n===1?500:0),{code:'CLEANUP_DEADLINE'});
  assert.equal(calls,1);
});
