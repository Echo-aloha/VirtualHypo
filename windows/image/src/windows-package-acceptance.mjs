import {createHash,randomUUID} from 'node:crypto';
import {open,lstat,rename,unlink} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {canonical,requireThat as need,shape,uuid} from './task-model.mjs';
import {checkInputPackage,spoolPackage,issueTicket,buildResultHeader,resultPackage} from './windows-file-stream.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export const packageAcceptanceSteps=Object.freeze(['wrong-key','old-instance','old-generation','disconnect','cancel','bad-digest','input','result']);
const expectedRejections=Object.freeze({
  'wrong-key':['rejected','EndOfStreamException','IOException','PACKAGE_AUTHENTICATION'],
  'old-instance':['rejected','PACKAGE_PIPE_PROCESS_ATTESTATION'],
  'old-generation':['rejected','UnauthorizedAccessException'],
  disconnect:['failed','EndOfStreamException','IOException'],
  cancel:['failed','OperationCanceledException','TaskCanceledException'],
  'bad-digest':['failed','PACKAGE_DIGEST']
});
export const fixturePath='acceptance.bin';
export const fixtureResult='acceptance-result.bin';

export function packageDiagnosticCases(cases){
  need(Array.isArray(cases)&&cases.length>0&&cases.length<=packageAcceptanceSteps.length&&
    new Set(cases).size===cases.length&&cases.every(step=>packageAcceptanceSteps.includes(step)),
    'PACKAGE_DIAGNOSTIC_CASES','AUTH');
  const ordered=['input','result',...packageAcceptanceSteps.slice(0,6)].filter(step=>
    cases.includes(step)||step==='input'&&cases.includes('result'));
  return ordered;
}

export function acceptanceCode(value){
  return typeof value==='string' && /^(?:[A-Z][A-Z0-9_]{1,63}|[A-Za-z][A-Za-z0-9]{0,47}Exception|SOCKET:[0-9]{1,6})$/.test(value)
    ?value:null;
}

export function packageAcceptanceJournal(root,record,session){
  const filename=path.join(root,'package-audit','package-acceptance-'+record.RunId.replaceAll('-','')+'.jsonl');
  const context={runId:record.RunId,releaseDigest:record.ReleaseDigest,vmId:record.VmId,
    environmentId:record.EnvironmentId,sessionId:session.sessionId,bootId:session.bootId,
    agentInstanceId:session.agentInstanceId,generation:session.generation};
  let count=0;
  let tail=Promise.resolve();
  return (event,caseEvidence)=>{
    const line=JSON.stringify({event,...context,...caseEvidence})+'\n';
    tail=tail.then(async()=>{
      need(count<32&&Buffer.byteLength(line)<=8192,'PACKAGE_ACCEPTANCE_DIAGNOSTICS_LIMIT');
      const handle=await open(filename,count++===0?'wx':'a',0o600);
      try{
        await handle.writeFile(line);
        await handle.sync();
      }finally{await handle.close();}
    });
    return tail;
  };
}

export function packageAcceptanceFixtures(){
  const content=Buffer.alloc(1024*1024,0x56);
  const manifest=Buffer.from(canonical([{path:fixturePath,sha256:hash(content),size:content.length}]));
  const prefix=Buffer.alloc(4);
  prefix.writeUInt32BE(manifest.length);
  const input=Buffer.concat([prefix,manifest,content]);
  const result=Buffer.alloc(1024*1024,0x34);
  return {input,descriptor:{count:1,size:input.length,sha256:hash(input)},
    result:{files:[{path:fixtureResult,sha256:hash(result),size:result.length}]}};
}

export function checkPackageAcceptance(record,proof,releaseDigest,now=Date.now()){
  shape(record,['RunId','ReleaseDigest','VmId','EnvironmentId','SessionId','Expires'],['DiagnosticCases']);
  need(uuid(record.RunId)&&/^[0-9a-f]{64}$/.test(record.ReleaseDigest)&&record.ReleaseDigest===releaseDigest&&
    record.VmId===proof.VmId&&record.EnvironmentId===proof.EnvironmentId&&record.SessionId===proof.SessionId&&
    Number.isSafeInteger(record.Expires)&&record.Expires>now&&record.Expires<=now+12*60*1000,
    'PACKAGE_ACCEPTANCE_RECORD','AUTH');
  if(Object.hasOwn(record,'DiagnosticCases'))packageDiagnosticCases(record.DiagnosticCases);
  return record;
}

async function* fileChunks(file){
  const handle=await open(file,'r');
  try{
    const size=(await handle.stat()).size;
    for(let offset=0;offset<size;offset+=65536){
      const bytes=Buffer.alloc(Math.min(65536,size-offset));
      need((await handle.read(bytes,0,bytes.length,offset)).bytesRead===bytes.length,'PACKAGE_ACCEPTANCE_READ');
      yield bytes;
    }
  }finally{await handle.close();}
}

export function openPackageAcceptance({record,session,binding,streams,link,current,root,journal=async()=>{}}){
  const diagnostic=Object.hasOwn(record,'DiagnosticCases');
  const steps=diagnostic?packageDiagnosticCases(record.DiagnosticCases):packageAcceptanceSteps;
  const gate={runId:record.RunId,releaseDigest:record.ReleaseDigest};
  const fixtures=packageAcceptanceFixtures();
  const {descriptor}=fixtures;
  const inputPackage=randomUUID(),outputPackage=randomUUID();
  const common={taskId:gate.runId,requestId:gate.runId,bindingDigest:gate.releaseDigest,acceptance:gate};
  const input={...common,packageId:inputPackage,direction:'input',size:descriptor.size,sha256:descriptor.sha256};
  const container={entrypoint:fixturePath,descriptor};
  let pending=null,next=0,controllerDone=false,aborted=false,working,healthy=false,cancellation,finishing=false;
  const tested=[];
  const valid=()=>!aborted&&record.Expires>Date.now()&&current()&&streams.ready;
  const direction=()=>steps[next]==='result'?'result':'input';
  function ticket(fields){return issueTicket(binding,session,fields);}
  async function log(event,fields){
    try{await journal(event,fields);}
    catch(error){if(diagnostic)throw error;}
  }
  async function logNative(ack){
    if(!diagnostic||ack?.status!=='CLEARED')return;
    for(const component of ['adapter','agent','supervisor']){
      const trace=ack.meta?.[component];
      if(typeof trace==='string'&&trace.length<=6144)await log('native-trace',{component,trace:JSON.parse(trace)});
    }
  }
  async function writeDiagnostic(outcome,guest){
    const file=path.join(root,'package-audit','package-diagnostic-'+gate.runId.replaceAll('-','')+'.json');
    const temp=file+'.partial';
    const result={Mode:'DIAGNOSTIC_ONLY',Outcome:outcome,RunId:gate.runId,ReleaseDigest:gate.releaseDigest,
      VmId:binding.vmId,EnvironmentId:record.EnvironmentId,SessionId:session.sessionId,
      BootId:session.bootId,AgentInstanceId:session.agentInstanceId,Generation:session.generation,
      Admitted:false,Consumed:0,GuestClear:guest,Cases:tested};
    const handle=await open(temp,'wx',0o600);
    try{
      try{await handle.writeFile(JSON.stringify(result));await handle.sync();}finally{await handle.close();}
      await rename(temp,file);
    }catch(error){
      await unlink(temp).catch(()=>{});
      throw error;
    }
  }
  function stage(entry,name){
    entry.phase=name;
    entry.timingMs[name]=Math.round(performance.now()-entry.started);
  }
  function evidence(entry,error){
    const observed=entry.before??(entry.id?streams.status(entry.id):null);
    const receipt=entry.permit?.ticket;
    return {testId:entry.step,endpoint:'harness-controller-data-pipe',operation:'package-acceptance',
      direction:entry.step==='result'?'result':'input',phase:entry.phase,
      expected:expectedRejections[entry.step]??['sealed'],
      actual:{state:observed?.state??null,code:acceptanceCode(observed?.code),
        authenticatedAtMs:observed?.authenticatedAtMs??null,terminalAtMs:observed?.terminalAtMs??null,
        observedTerminal:observed?.observedTerminal??null,
        cancelRequested:entry.cancelled===true},
      errorCode:acceptanceCode(error?.code),errorClass:acceptanceCode(error?.name),
      transferId:receipt?.transferId??entry.id,
      requestId:receipt?.requestId??null,packageId:receipt?.packageId??null,
      expectedBytes:receipt?.size??null,verifiedBytes:entry.verifiedBytes??null,
      digestVerified:entry.digestVerified??null,cleanup:entry.cleanup??null,
      route:entry.route,timingMs:entry.timingMs};
  }
  function cancel(){
    if(cancellation)return cancellation;
    aborted=true;
    cancellation=(async()=>{
      if(pending?.id)streams.cancel(pending.id);
      link.abort(gate.runId);
      await working?.catch(()=>{});
      let local='NOT_REQUIRED',guest='UNCONFIRMED';
      try{
        if(pending?.id){
          local='UNCONFIRMED';
          const file=streams.file(pending.id);
          // An unknown helper state cannot be turned into a clearance by unlinking its path.
          if(!diagnostic||['failed','rejected','sealed'].includes(streams.status(pending.id).state)){
            await streams.remove(pending.id);
            if(await filesAbsent(file))local='ABSENT';
          }
        }
      }finally{
        const ack=await link.validationClear(gate).catch(()=>null);
        if(ack?.status==='CLEARED')guest='CLEARED';
        await logNative(ack).catch(()=>{});
        await journal('failure-cleanup',{testId:pending?.step??null,transferId:pending?.id??null,local,guest}).catch(()=>{});
        if(diagnostic)await writeDiagnostic('STOP_REQUESTED',guest).catch(()=>{});
      }
    })();
    return cancellation;
  }
  async function receipt(){
    const ack=await link.validationClear(gate);
    need(ack.status==='CLEARED'&&valid()&&tested.length===steps.length&&healthy,'PACKAGE_ACCEPTANCE_CLEAR');
    const result={RunId:gate.runId,ReleaseDigest:gate.releaseDigest,VmId:binding.vmId,
      EnvironmentId:record.EnvironmentId,SessionId:session.sessionId,BootId:session.bootId,
      AgentInstanceId:session.agentInstanceId,Generation:session.generation,Checks:tested,
      ControlWhileStreaming:healthy,GuestTaskIdentityDenied:true,InputSha256:descriptor.sha256,ResultSha256:tested.at(-1).sha256,
      Admitted:false,Consumed:0,CompletedAt:new Date().toISOString()};
    const file=path.join(root,'package-streams',gate.runId.replaceAll('-','')+'.receipt');
    const handle=await open(file,'wx',0o600);
    try{
      try{await handle.writeFile(JSON.stringify(result));await handle.sync();}
      finally{await handle.close();}
      need(valid(),'PACKAGE_ACCEPTANCE_CLEAR');
    }catch(error){
      // Only remove a receipt created by this run. A failed exclusive open owns nothing.
      await unlink(file);
      throw error;
    }
    controllerDone=true;
  }
  async function diagnosticReceipt(){
    const ack=await link.validationClear(gate);
    need(ack.status==='CLEARED'&&valid()&&tested.length===steps.length,'PACKAGE_DIAGNOSTIC_CLEAR');
    await logNative(ack);
    await log('diagnostic-cleared',{testId:null,local:'ABSENT',guest:'CLEARED'});
    await writeDiagnostic('CLEARED','CLEARED');
    controllerDone=true;
  }
  async function stageResult(entry){
    stage(entry,'guest-result-offer');
    const reply=await link.validationOffer(gate,outputPackage);
    const descriptor=reply.meta;
    const header=buildResultHeader(gate.runId,gate.releaseDigest,fixtures.result.files);
    const expectation=hash(Buffer.concat([header.bytes,Buffer.alloc(1024*1024,0x34)]));
    need(reply.status==='PRESENT'&&descriptor?.packageId===outputPackage&&descriptor.attemptId===gate.runId&&
      descriptor.bindingDigest===gate.releaseDigest&&descriptor.size===header.bytes.length+1024*1024&&
      descriptor.sha256===expectation,'PACKAGE_ACCEPTANCE_RESULT');
    const fields={...common,packageId:outputPackage,attemptId:gate.runId,direction:'result',size:descriptor.size,sha256:descriptor.sha256};
    const offered=ticket(fields);
    entry.id=offered.transferId;
    stage(entry,'route-result');
    await link.validationResult(session,fields,async (received,confirmed)=>{
      await resultPackage(received,confirmed,fixtures.result,gate.runId,async (_,chunks)=>{
        for await(const _part of chunks){}
      },gate.releaseDigest);
      const copy=await spoolPackage(streams.file(entry.id),fileChunks(received),fields.size,valid);
      need(copy.sha256===fields.sha256,'PACKAGE_ACCEPTANCE_RESULT_DIGEST');
      entry.verifiedBytes=copy.size;
      entry.digestVerified=true;
    },valid,data=>entry.route=data,true); // Acceptance cannot recover a result from local bytes alone.
    stage(entry,'arm-harness-result');
    entry.permit=streams.register('harness',offered);
  }
  async function filesAbsent(file){
    for(const name of [file,file+'.partial']){
      if(await lstat(name).catch(error=>{if(error.code!=='ENOENT')throw error;}))return false;
    }
    return true;
  }
  async function completeStep(entry){
    const {step}=entry;
    const {ticket}=entry.permit;
    stage(entry,'check-transfer-outcome');
    const before=entry.before=streams.status(entry.id);
    const expected=expectedRejections[step];
    let verdict='PASS';
    if(expected){
      const matches=before.state===expected[0]&&expected.slice(1).includes(before.code)&&
        (step!=='cancel'||entry.cancelled);
      if(diagnostic){
        const refused=before.state==='rejected'&&before.observedTerminal==='rejected'&&before.authenticatedAtMs==null;
        const interrupted=before.state==='failed'&&before.observedTerminal==='failed'&&Number.isSafeInteger(before.authenticatedAtMs)&&
          (step==='bad-digest'?before.code==='PACKAGE_DIGEST':
            ['EndOfStreamException','IOException','OperationCanceledException','TaskCanceledException'].includes(before.code));
        const authCase=['wrong-key','old-instance','old-generation'].includes(step);
        need(valid()&&(authCase?refused:interrupted),'PACKAGE_DIAGNOSTIC_UNSAFE_NEGATIVE');
        if(!matches)verdict='ASSERTION_MISMATCH';
      }else need(matches,'PACKAGE_ACCEPTANCE_NEGATIVE');
      stage(entry,'check-no-sealed-file');
      entry.cleanup=await filesAbsent(streams.file(entry.id))?'ABSENT':'PRESENT';
      need(entry.cleanup==='ABSENT','PACKAGE_ACCEPTANCE_NEGATIVE_SEALED');
    }else{
      need(before.state==='sealed','PACKAGE_ACCEPTANCE_TERMINAL');
      if(step==='input'){
        stage(entry,'verify-controller-input');
        const file=streams.file(entry.id);
        checkInputPackage(file,{project:descriptor,entrypoint:fixturePath});
        entry.verifiedBytes=ticket.size;
        entry.digestVerified=true;
        stage(entry,'route-input');
        await link.validationInput(session,input,container,fileChunks(file),valid,data=>entry.route=data,true);
      }
    }
    stage(entry,'remove-controller-file');
    await streams.remove(entry.id);
    entry.cleanup=await filesAbsent(streams.file(entry.id))?'ABSENT':'PRESENT';
    need(entry.cleanup==='ABSENT',diagnostic?'PACKAGE_DIAGNOSTIC_LOCAL_CLEAR':'PACKAGE_ACCEPTANCE_LOCAL_CLEAR');
    // The diagnostic record is independent of the legacy success receipt.
    await log(verdict==='PASS'?'case-pass':'case-mismatch',{...evidence(entry),verdict});
    const check={step,transferId:ticket.transferId,sha256:ticket.sha256,outcome:before.state,code:before.code??null};
    tested.push(diagnostic?{...check,verdict,cleanup:entry.cleanup,verifiedBytes:entry.verifiedBytes??null,
      digestVerified:entry.digestVerified??null}:check);
    next++;
    pending=null;
    if(!diagnostic&&next===steps.length){
      // The client treats ready with a changed step as success. Keep it waiting
      // until guest cleanup and the durable receipt have both completed.
      finishing=true;
      stage(entry,'verify-and-write-success-receipt');
      await receipt();
    }
  }
  function launch(entry,work){
    working=Promise.resolve().then(work).catch(async error=>{
      aborted=true;
      try{await journal('case-fail',entry?evidence(entry,error):{testId:null,errorCode:acceptanceCode(error?.code)});}
      catch(writeError){error.diagnosticWriteCode=acceptanceCode(writeError.code)??'PACKAGE_ACCEPTANCE_DIAGNOSTICS';}
      throw error;
    });
    // Keep the verified failure available to the lifecycle waiter.
    working.catch(()=>{});
  }
  return {
    get done(){return controllerDone;},
    get failed(){return aborted;},
    cancel,
    async awaitCompletion(){
      await log('start',{admission:'CLOSED',mode:diagnostic?'DIAGNOSTIC_ONLY':'ACCEPTANCE',cases:steps});
      while(valid()&&!controllerDone){
        if(steps[next]==='result'&&pending?.id&&streams.status(pending.id).state==='connected'&&!pending.probed){
          const entry=pending;
          entry.probed=true;
          launch(entry,async()=>{
            stage(entry,'control-while-streaming');
            const peer=await link.identity();
            healthy=peer.status==='PRESENT'&&peer.meta.bootId===session.bootId&&valid();
            need(healthy,'PACKAGE_ACCEPTANCE_HEALTH');
          });
        }
        await sleep(75);
      }
      await working;
      need(controllerDone&&valid(),'PACKAGE_ACCEPTANCE_UNRESOLVED','PEER');
    },
    handle(q){
      if(q.step==='status'){
        shape(q,['action','step']);
        return {runId:gate.runId,next:steps[next]??null,
          ...(diagnostic?{diagnosticCases:steps}:{}),
          state:aborted?'blocked':controllerDone?'complete':!valid()?'unavailable':finishing?'finalizing':
            diagnostic&&next===steps.length?'complete':pending?
              (pending.completing?'verifying':pending.permit?streams.status(pending.id).state:'arming'):'ready'};
      }
      shape(q,['action','step','runId']);
      need(q.runId===gate.runId&&valid()&&!controllerDone,'PACKAGE_ACCEPTANCE_CONTEXT','AUTH');
      if(diagnostic&&q.step==='finish'){
        need(next===steps.length&&!finishing&&!pending,'PACKAGE_DIAGNOSTIC_STEP');
        finishing=true;
        launch(null,diagnosticReceipt);
        return {phase:'FINALIZING'};
      }
      if(diagnostic&&q.step==='abort'){
        need(!finishing,'PACKAGE_DIAGNOSTIC_STEP');
        const prior=working;
        aborted=true;
        launch(pending,async()=>{await prior;need(false,'PACKAGE_DIAGNOSTIC_CLIENT_STOP');});
        return {phase:'STOPPING'};
      }
      need(next<steps.length&&!finishing,'PACKAGE_ACCEPTANCE_STEP');
      if(q.step==='open'){
        if(!pending){
          pending={id:null,permit:null,completing:false,step:steps[next],started:performance.now(),timingMs:{}};
          const entry=pending;
          if(direction()==='input'){
            const offered=ticket(input);
            entry.id=offered.transferId;
            entry.permit=streams.register('harness',offered);
          }else launch(entry,()=>stageResult(entry));
        }
        return {step:steps[next],state:pending.permit?streams.status(pending.id).state:'arming',
          ...(pending.permit?{permit:pending.permit}:{})};
      }
      need(pending?.permit&&!pending.completing,'PACKAGE_ACCEPTANCE_CONTEXT');
      if(q.step==='cancel'){
        need(steps[next]==='cancel'&&!pending.cancelled&&streams.status(pending.id).state==='connected','PACKAGE_ACCEPTANCE_STEP');
        pending.cancelled=true;
        streams.cancel(pending.id);
        return {phase:'CANCELLING'};
      }
      need(q.step==='complete','PACKAGE_ACCEPTANCE_STEP');
      const entry=pending;
      entry.completing=true;
      const prior=working;
      launch(entry,async()=>{await prior;await completeStep(entry);});
      return {phase:'VERIFYING'};
    }
  };
}
