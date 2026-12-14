import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {lstat,mkdtemp,mkdir,open,readFile,realpath,rm,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {B} from '../src/project-model.mjs';
import {canonical} from '../src/task-model.mjs';
import {buildResultHeader,checkInputPackage,resultPackage,spoolPackage} from '../src/windows-file-stream.mjs';
import {acceptanceCode,checkPackageAcceptance,openPackageAcceptance,packageAcceptanceFixtures,packageDiagnosticCases,
  packageAcceptanceJournal} from '../src/windows-package-acceptance.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const id=()=>randomUUID();
const digest='e'.repeat(64);

async function temporary(t,prefix){
  const parent=await realpath(tmpdir());
  const root=await mkdtemp(path.join(parent,prefix));
  assert.equal(path.dirname(root),parent);
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

function input(files){
  const header=Buffer.from(canonical(files.map(({path,bytes})=>({path,size:bytes.length,sha256:hash(bytes)}))));
  const length=Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  const bytes=Buffer.concat([length,header,...files.map(x=>x.bytes)]);
  return {bytes,request:{entrypoint:files[0].path,project:{size:bytes.length,count:files.length,sha256:hash(bytes)}}};
}

async function verifyInput(t,files){
  const root=await temporary(t,'vh3-input-');
  const {bytes,request}=input(files);
  const file=path.join(root,'input.sealed');
  await writeFile(file,bytes,{flag:'wx'});
  checkInputPackage(file,request);
  const actual=await readFile(file);
  assert.equal(actual.length,request.project.size);
  assert.equal(hash(actual),request.project.sha256);
}

async function verifyResult(t,size){
  const payload=randomBytes(size), attempt=id();
  const files=[{path:'output.bin',size,sha256:hash(payload)}];
  const {bytes:header}=buildResultHeader(attempt,digest,files);
  const bytes=Buffer.concat([header,payload]);
  const ticket={direction:'result',attemptId:attempt,bindingDigest:digest,size:bytes.length,sha256:hash(bytes)};
  const root=await temporary(t,'vh3-result-');
  const file=path.join(root,'result.sealed');
  await writeFile(file,bytes,{flag:'wx'});
  await resultPackage(file,ticket,{files},attempt,async(entry,chunks)=>{
    const received=createHash('sha256');
    let count=0;
    for await(const part of chunks){
      assert.ok(part.length<=65536);
      count+=part.length;
      received.update(part);
    }
    assert.equal(count,size);
    assert.equal(received.digest('hex'),entry.sha256);
  });
}

async function maintenance(t,diagnosticCases,overrideJournal,holdClear){
  const root=await temporary(t,'vh3-acceptance-diagnostic-');
  await mkdir(path.join(root,'package-audit'));
  const record={RunId:id(),ReleaseDigest:digest,VmId:id(),EnvironmentId:id(),SessionId:id(),Expires:Date.now()+10000};
  if(diagnosticCases)record.DiagnosticCases=diagnosticCases;
  const session={sessionId:record.SessionId,environmentId:record.EnvironmentId,bootId:id(),agentInstanceId:id(),generation:40};
  const binding={vmId:record.VmId,nodeId:id(),deploymentId:id()};
  const file=transfer=>path.join(root,transfer);
  const {result}=packageAcceptanceFixtures();
  const {bytes:header}=buildResultHeader(record.RunId,digest,result.files);
  const resultBytes=Buffer.concat([header,Buffer.alloc(1024*1024,0x34)]);
  let current=true, state={state:'ready'}, sealed=false, clear=0;
  const ackRequired=[];
  const gate=openPackageAcceptance({root,record,session,binding,current:()=>current,
    journal:overrideJournal??packageAcceptanceJournal(root,record,session),
    streams:{ready:true,status:()=>state,register:(_,ticket)=>({ticket,key:'never log this secret'}),
      file,remove:async transfer=>{await unlink(file(transfer)).catch(error=>{if(error.code!=='ENOENT')throw error;});},
      cancel:()=>{}},
    link:{abort(){},validationClear:async()=>{clear++;await holdClear;return {status:'CLEARED'};},
      validationInput:async(_session,_fields,_container,_source,_valid,_trace,requireAck)=>{
        ackRequired.push(requireAck);
        sealed=true;
      },
      identity:async()=>({status:'PRESENT',meta:{bootId:session.bootId}}),
      validationOffer:async(_,packageId)=>({status:'PRESENT',meta:{packageId,attemptId:record.RunId,
        bindingDigest:digest,size:resultBytes.length,sha256:hash(resultBytes)}}),
      validationResult:async(_,fields,receive,_valid,_trace,requireAck)=>{
        ackRequired.push(requireAck);
        const source=file('independent-result-fixture');
        await writeFile(source,resultBytes);
        await receive(source,fields);
      }}});
  return {record,session,binding,root,gate,file,ackRequired,stop:()=>{current=false;},set:value=>{state=value;},
    counts:()=>({sealed,clear}),send:(step,runId=record.RunId)=>gate.handle({action:'packageAcceptance',step,
      ...(step==='status'?{}:{runId})}),journal:async()=>
      (await readFile(path.join(root,'package-audit','package-acceptance-'+record.RunId.replaceAll('-','')+'.jsonl'),'utf8'))
        .trim().split('\n').map(line=>JSON.parse(line))};
}

test('F01 offline: protected record rejects other session, expiry and release',async t=>{
  const f=await maintenance(t);
  const proof={VmId:f.record.VmId,EnvironmentId:f.record.EnvironmentId,SessionId:f.record.SessionId};
  assert.equal(checkPackageAcceptance(f.record,proof,digest),f.record);
  assert.throws(()=>checkPackageAcceptance(f.record,{...proof,SessionId:id()},digest),{code:'PACKAGE_ACCEPTANCE_RECORD'});
  assert.throws(()=>checkPackageAcceptance({...f.record,Expires:0},proof,digest),{code:'PACKAGE_ACCEPTANCE_RECORD'});
  assert.throws(()=>checkPackageAcceptance(f.record,proof,'f'.repeat(64)),{code:'PACKAGE_ACCEPTANCE_RECORD'});
});

test('diagnostic-only accepts only registered cases and inserts the fixed upload before a result',()=>{
  assert.deepEqual(packageDiagnosticCases(['bad-digest']),['bad-digest']);
  assert.deepEqual(packageDiagnosticCases(['cancel','result']),['input','result','cancel']);
  for(const cases of ['input',[],['input','input'],['run'],['commit'],['RESULT'],[null]]){
    assert.throws(()=>packageDiagnosticCases(cases),{code:'PACKAGE_DIAGNOSTIC_CASES'});
  }
});

test('diagnostic-only records a safely rejected mismatch, then runs a separate case with no acceptance receipt',async t=>{
  const f=await maintenance(t,['old-generation','old-instance']);
  const completion=f.gate.awaitCompletion();
  completion.catch(()=>{});
  async function waitFor(predicate){
    for(let i=0;i<100;i++){
      if(predicate())return;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.fail('diagnostic state did not advance');
  }
  assert.deepEqual(f.send('status').diagnosticCases,['old-instance','old-generation']);
  assert.throws(()=>f.send('finish'),{code:'PACKAGE_DIAGNOSTIC_STEP'});
  const first=f.send('open');
  f.set({state:'rejected',code:'Win32Exception',observedTerminal:'rejected',authenticatedAtMs:null});
  f.send('complete');
  await waitFor(()=>f.send('status').next==='old-generation');
  f.set({state:'ready'});
  const second=f.send('open');
  assert.notEqual(first.permit.ticket.transferId,second.permit.ticket.transferId);
  f.set({state:'rejected',code:'UnauthorizedAccessException',observedTerminal:'rejected',authenticatedAtMs:null});
  f.send('complete');
  await waitFor(()=>f.send('status').state==='complete');
  assert.equal(f.gate.done,false);
  assert.throws(()=>f.send('open'),{code:'PACKAGE_ACCEPTANCE_STEP'});
  assert.equal(f.send('finish').phase,'FINALIZING');
  await completion;
  const result=JSON.parse(await readFile(path.join(f.root,'package-audit','package-diagnostic-'+f.record.RunId.replaceAll('-','')+'.json'),'utf8'));
  assert.equal(result.Mode,'DIAGNOSTIC_ONLY');
  assert.equal(result.Outcome,'CLEARED');
  assert.equal(result.Admitted,false);
  assert.equal(result.Consumed,0);
  assert.deepEqual(result.Cases.map(x=>x.verdict),['ASSERTION_MISMATCH','PASS']);
  assert.ok(result.Cases.every(x=>x.cleanup==='ABSENT'));
  assert.equal((await f.journal()).find(x=>x.event==='case-mismatch').actual.code,'Win32Exception');
  await assert.rejects(lstat(path.join(f.root,'package-streams',f.record.RunId.replaceAll('-','')+'.receipt')),{code:'ENOENT'});
});

test('diagnostic-only cannot continue from an unknown or accepted negative transfer',async t=>{
  for(const failed of [
    {state:'failed',code:'PACKAGE_EXPIRED',observedTerminal:'failed',authenticatedAtMs:null},
    {state:'sealed',observedTerminal:'sealed',authenticatedAtMs:10}
  ]){
    const f=await maintenance(t,['wrong-key','old-instance']);
    const completion=assert.rejects(f.gate.awaitCompletion(),{code:'PACKAGE_DIAGNOSTIC_UNSAFE_NEGATIVE'});
    f.send('open');
    f.set(failed);
    f.send('complete');
    await completion;
    await f.gate.cancel();
    assert.throws(()=>f.send('open'),{code:'PACKAGE_ACCEPTANCE_CONTEXT'});
    const result=JSON.parse(await readFile(path.join(f.root,'package-audit','package-diagnostic-'+f.record.RunId.replaceAll('-','')+'.json'),'utf8'));
    assert.equal(result.Outcome,'STOP_REQUESTED');
    assert.equal(result.Cases.length,0);
  }
});

test('disconnect cannot pass on an authentication failure after READY',async t=>{
  const f=await maintenance(t,['disconnect']);
  const completion=assert.rejects(f.gate.awaitCompletion(),{code:'PACKAGE_DIAGNOSTIC_UNSAFE_NEGATIVE'});
  f.send('open');
  f.set({state:'failed',code:'UnauthorizedAccessException',observedTerminal:'failed',authenticatedAtMs:732});
  f.send('complete');
  await completion;
  assert.equal(f.gate.done,false);
  await f.gate.cancel();
});

test('a bad-digest test cannot count a truncated stream as receiver digest rejection',async t=>{
  const f=await maintenance(t,['bad-digest']);
  const completion=assert.rejects(f.gate.awaitCompletion(),{code:'PACKAGE_DIAGNOSTIC_UNSAFE_NEGATIVE'});
  f.send('open');
  f.set({state:'failed',code:'EndOfStreamException',observedTerminal:'failed',authenticatedAtMs:10});
  f.send('complete');
  await completion;
  await f.gate.cancel();
  const event=(await f.journal()).find(entry=>entry.event==='case-fail');
  assert.equal(event.testId,'bad-digest');
  assert.deepEqual(event.expected,['failed','PACKAGE_DIGEST']);
  assert.equal(event.actual.code,'EndOfStreamException');
});

test('logging errors stop a diagnostic without changing the formal assertion result',async t=>{
  const journal=async()=>{throw Object.assign(new Error('fixture denied'),{code:'EACCES'});};
  const diagnosis=await maintenance(t,['wrong-key'],journal);
  await assert.rejects(diagnosis.gate.awaitCompletion(),{code:'EACCES'});
  await diagnosis.gate.cancel();
  const formal=await maintenance(t,undefined,journal);
  const completion=assert.rejects(formal.gate.awaitCompletion(),{code:'PACKAGE_ACCEPTANCE_NEGATIVE'});
  formal.send('open');
  formal.set({state:'rejected',code:'Win32Exception'});
  formal.send('complete');
  await completion;
  await formal.gate.cancel();
});

async function formalInput(t,holdClear){
  const f=await maintenance(t,undefined,undefined,holdClear);
  await mkdir(path.join(f.root,'package-streams'));
  const completion=f.gate.awaitCompletion();
  completion.catch(()=>{});
  const advance=async predicate=>{
    for(let i=0;i<100;i++){
      if(predicate())return;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.fail('fixture did not reach its next acceptance stage');
  };
  const rejection=[
    ['wrong-key','rejected','EndOfStreamException'],
    ['old-instance','rejected','PACKAGE_PIPE_PROCESS_ATTESTATION'],
    ['old-generation','rejected','UnauthorizedAccessException'],
    ['disconnect','failed','EndOfStreamException'],
    ['cancel','failed','TaskCanceledException'],
    ['bad-digest','failed','PACKAGE_DIGEST']
  ];
  for(const [testId,state,code] of rejection){
    f.set({state:'ready'});
    assert.equal(f.send('open').step,testId);
    if(testId==='cancel'){f.set({state:'connected'});f.send('cancel');}
    f.set({state,code});
    f.send('complete');
    await advance(()=>f.send('status').next!==testId);
  }
  const {ticket}=f.send('open').permit;
  await writeFile(f.file(ticket.transferId),packageAcceptanceFixtures().input);
  f.set({state:'sealed'});
  return {f,ticket,completion,advance};
}

test('formal acceptance stops when a partial file survives input cleanup',async t=>{
  const {f,ticket,completion}=await formalInput(t);
  await writeFile(f.file(ticket.transferId)+'.partial','incomplete');
  f.send('complete');
  await assert.rejects(completion,{code:'PACKAGE_ACCEPTANCE_LOCAL_CLEAR'});
  assert.equal(f.send('status').state,'blocked');
  assert.equal(f.gate.done,false);
  await f.gate.cancel();
});

async function formalFinalizing(t){
  const clear=Promise.withResolvers();
  const {f,completion,advance}=await formalInput(t,clear.promise);
  f.send('complete');
  await advance(()=>f.send('status').next==='result');
  f.set({state:'ready'});
  await advance(()=>Boolean(f.send('open').permit));
  f.set({state:'connected'});
  await new Promise(resolve=>setTimeout(resolve,175));
  f.set({state:'sealed'});
  f.send('complete');
  try{
    await advance(()=>f.counts().clear===1);
    assert.equal(f.send('status').state,'finalizing');
    assert.equal(f.gate.done,false);
    assert.deepEqual(f.ackRequired,[true,true]);
    return {f,completion,advance,clear,receiptPath:path.join(f.root,'package-streams',f.record.RunId.replaceAll('-','')+'.receipt')};
  }catch(error){clear.resolve();throw error;}
}

// Guest clearance is held after the final journal sync. The next sync is the receipt.
async function interceptReceiptSync(t,f,callback){
  const probe=await open(f.file('sync-probe'),'wx');
  const prototype=Object.getPrototypeOf(probe);
  await probe.close();
  const original=prototype.sync;
  t.mock.method(prototype,'sync',async function(){
    await callback();
    return original.call(this);
  },{times:1});
}

test('formal receipt write failure blocks completion and removes the incomplete receipt',async t=>{
  const {f,completion,clear,receiptPath}=await formalFinalizing(t);
  try{
    await interceptReceiptSync(t,f,()=>{throw Object.assign(new Error('receipt sync failed'),{code:'EIO'});});
  }finally{clear.resolve();}
  await assert.rejects(completion,{code:'EIO'});
  assert.equal(f.send('status').state,'blocked');
  assert.equal(f.gate.done,false);
  await assert.rejects(lstat(receiptPath),{code:'ENOENT'});
  await f.gate.cancel();
});

test('formal receipt creation never overwrites or deletes a prior receipt',async t=>{
  const {f,completion,clear,receiptPath}=await formalFinalizing(t);
  try{await writeFile(receiptPath,'prior',{flag:'wx'});}finally{clear.resolve();}
  await assert.rejects(completion,{code:'EEXIST'});
  assert.equal(f.send('status').state,'blocked');
  assert.equal(await readFile(receiptPath,'utf8'),'prior');
  await f.gate.cancel();
});

test('F07 offline: formal acceptance requires both ACKs and waits for cleanup and receipt sync',async t=>{
  const {f,completion,advance,clear,receiptPath}=await formalFinalizing(t);
  const sync=Promise.withResolvers();
  let syncing=false;
  try{
    await interceptReceiptSync(t,f,()=>{syncing=true;return sync.promise;});
    clear.resolve();
    await advance(()=>syncing);
    assert.equal(f.send('status').state,'finalizing');
    assert.equal(f.gate.done,false);
  }finally{clear.resolve();sync.resolve();}
  await completion;
  assert.equal(f.send('status').state,'complete');
  const checks=(await f.journal()).filter(event=>event.event==='case-pass');
  assert.equal(checks.length,8);
  assert.equal(checks[6].digestVerified,true);
  assert.equal(checks[7].digestVerified,true);
  assert.ok(checks[7].verifiedBytes>=1024*1024);
  const receipt=JSON.parse(await readFile(receiptPath,'utf8'));
  assert.deepEqual(receipt.Checks.map(check=>check.step),checks.map(check=>check.testId));
  assert.equal(receipt.Admitted,false);
  assert.equal(receipt.Consumed,0);
  assert.equal(receipt.ControlWhileStreaming,true);
});

test('F02 offline: 1 KiB input container',t=>verifyInput(t,[{path:'input.bin',bytes:randomBytes(1024)}]));
test('F03 offline: 1 KiB result container',t=>verifyResult(t,1024));
test('F04 offline: 1 MiB random input container',t=>verifyInput(t,[{path:'input.bin',bytes:randomBytes(1024*1024)}]));
test('F05 offline: 1 MiB random result container',t=>verifyResult(t,1024*1024));
test('F06 offline: multi-file nested input container',t=>verifyInput(t,
  ['data/a.bin','data/sub/b.bin','input.bin'].map((name,i)=>({path:name,bytes:randomBytes(1024+i)}))));

test('F07 offline: a passed case survives later failure, and the route never starts',async t=>{
  const f=await maintenance(t);
  const completion=assert.rejects(f.gate.awaitCompletion(),{code:'PACKAGE_ACCEPTANCE_NEGATIVE'});
  const first=f.send('open').permit.ticket;
  f.set({state:'rejected',code:'EndOfStreamException',terminalAtMs:8});
  f.send('complete');
  for(let i=0;i<100&&f.send('status').next==='wrong-key';i++)await new Promise(resolve=>setTimeout(resolve,10));
  const second=f.send('open').permit.ticket;
  f.set({state:'failed',code:'PACKAGE_EXPIRED',terminalAtMs:55000});
  f.send('complete');
  await completion;
  await f.gate.cancel();
  const [start,passed,failed,cleanup]=await f.journal();
  assert.equal(start.admission,'CLOSED');
  assert.equal(passed.event,'case-pass');
  assert.equal(passed.transferId,first.transferId);
  assert.equal(passed.actual.code,'EndOfStreamException');
  assert.equal(failed.testId,'old-instance');
  assert.equal(failed.phase,'check-transfer-outcome');
  assert.deepEqual(failed.expected,['rejected','PACKAGE_PIPE_PROCESS_ATTESTATION']);
  assert.equal(failed.actual.code,'PACKAGE_EXPIRED');
  assert.equal(failed.transferId,second.transferId);
  assert.equal(failed.bootId,f.session.bootId);
  assert.equal(failed.digestVerified,null);
  assert.equal(cleanup.local,'ABSENT');
  assert.equal(cleanup.guest,'CLEARED');
  assert.deepEqual(f.counts(),{sealed:false,clear:1});
  assert.doesNotMatch(JSON.stringify([start,passed,failed,cleanup]),/never log this secret/);
});

test('F08 offline: wrong maintenance identity/call is rejected; diagnostics do not accept raw exception messages',async t=>{
  const f=await maintenance(t);
  assert.throws(()=>f.send('open',id()),{code:'PACKAGE_ACCEPTANCE_CONTEXT'});
  f.send('open');
  assert.throws(()=>f.send('commit'),{code:'PACKAGE_ACCEPTANCE_STEP'});
  f.stop();
  assert.throws(()=>f.send('open'),{code:'PACKAGE_ACCEPTANCE_CONTEXT'});
  assert.equal(acceptanceCode('bad file C:\\private\\input'),null);
  assert.equal(acceptanceCode('Win32Exception'),'Win32Exception');
  assert.equal(acceptanceCode('SOCKET:10054'),'SOCKET:10054');
  assert.deepEqual(f.counts(),{sealed:false,clear:0});
});

test('F09 offline: input and result validators reject path escape and over-limit payloads',async t=>{
  await assert.rejects(verifyInput(t,[{path:'../bad.bin',bytes:Buffer.from('fixture')}]));
  await assert.rejects(verifyInput(t,[{path:'input.bin',bytes:Buffer.alloc(B.input+B.header+1)}]),{code:'PROJECT_LIMIT'});
  const result={size:1,sha256:hash(Buffer.alloc(1))};
  assert.throws(()=>buildResultHeader(id(),digest,[{...result,path:'../bad.bin'}]));
  assert.throws(()=>buildResultHeader(id(),digest,[{...result,path:'artifact.bin',size:B.output+1}]),
    {code:'PACKAGE_ARTIFACT_LIMIT'});
});

test('F10 offline: interrupted local spool deletes its original partial object',async t=>{
  const root=await temporary(t,'vh3-interrupt-');
  const file=path.join(root,'input.sealed');
  async function* interrupted(){
    yield Buffer.alloc(1024);
    throw Object.assign(new Error('fixture stopped'),{code:'FIXTURE_INTERRUPTED'});
  }
  await assert.rejects(spoolPackage(file,interrupted(),B.input,()=>true),{code:'FIXTURE_INTERRUPTED'});
  await assert.rejects(lstat(file),{code:'ENOENT'});
});
