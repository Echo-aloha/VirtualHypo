import {handoff,requireTurn,delivered} from './handoff.mjs';
import {ownerEnabled} from './service-config.mjs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {setTimeout as sleep} from 'node:timers/promises';
import {requireThat as need, shape, digest, uuid} from './task-model.mjs';
import {Authority, files} from './service-storage.mjs';
import {TaskStore} from './task-store.mjs';
import {ProjectStore} from './project-store.mjs';
import {Scheduler} from './scheduler.mjs';
import {consumeWindowsSubmission, invalidateWindowsSession, markWindowsSessionReady, openWindowsAuthority, requireWindowsDevelopmentGrant,
  controlWindowsRuntime, windowsProofBootId, windowsRuntimeSession, windowsSessionActive, verifyWindowsDomainToken,
  windowsReservedAcceptance,windowsAcceptanceReservationCurrent} from './windows-authority.mjs';
import {windowsTaskLink} from './windows-task-link.mjs';
import {unpackLocal} from './e-profile.mjs';
import {B} from './project-model.mjs';
import {WindowsStreamHost,issueTicket,importInput,buildResultHeader,resultPackageId,spoolPackage} from './windows-file-stream.mjs';
import {checkPackageAcceptance,openPackageAcceptance,packageAcceptanceJournal} from './windows-package-acceptance.mjs';

// Host intent and Supervisor start use different wall clocks. Leave a small
// margin before the first persistent finalize, inside the original deadline.
// Never shift a timestamp or relax receipt validation on initial or late reads.
export async function requestWindowsCleanup(transport,binding,persistent,remaining){
  if(persistent){
    need(remaining()>100,'CLEANUP_DEADLINE','PEER');
    await sleep(100);
  }
  const left=remaining();
  need(left>0,'CLEANUP_DEADLINE','PEER');
  return transport.finalize(binding,left);
}

// One synchronous owner per live Controller session. CLI commands run in separate
// processes and retain their existing shared CLI identity. A second submitter
// leaves business usable, but only the normal lifecycle may retire a shared boot.
export function sessionControls(){
  let owner;
  const shared=Symbol('shared');
  function participant(instance){
    need(instance===undefined||uuid(instance),'INVALID_FIELDS');
    return instance??'cli';
  }
  return {
    command(project,sessionId,apply){
      shape(project,['action','command','sessionId'],['instance']);
      const actor=participant(project.instance);
      const command=project.command;
      need(project.sessionId===sessionId && ['prepare','keep','release','reset'].includes(command),
        'WINDOWS_SESSION_STALE','AUTH');
      need(owner===actor || (owner===undefined && command==='prepare'),'HARNESS_SESSION_NOT_OWNED','AUTH');
      const action=command==='release'?'RELEASE':command==='reset'?'RESET':'OPEN';
      apply(action);
      owner=actor;
      return action;
    },
    submitted(instance){
      const actor=participant(instance);
      owner=owner===undefined||owner===actor?actor:shared;
    }
  };
}

// Only the existing Windows Controller opens this backend. The installer
// publishes the session record after the guest supervisor and bridge exist.
export function openWindowsBusiness({root,key,binding,clientSid,read,observe}) {
  let installed;
  try { installed=JSON.parse(read('security/business.json',4096)); }
  catch(error){ if(error.code==='ENOENT')return null; throw error; }
  shape(installed,['sessionId','agentInstanceId'],['domainSha256','packageAcceptance','handoffInvocation']);
  const proof=JSON.parse(read('security/g1.json',32768).toString('utf8').replace(/^\uFEFF/,''));
  const persistent=proof.EnvironmentId!==undefined;
  const acceptanceRecord=installed.packageAcceptance===undefined?null:
    checkPackageAcceptance(installed.packageAcceptance,proof,createHash('sha256')
      .update(readFileSync(new URL('../deploy/windows-release.json',import.meta.url))).digest('hex'));
  need(persistent ? typeof installed.domainSha256==='string' && /^[0-9a-f]{64}$/.test(installed.domainSha256) :
    installed.domainSha256===undefined,'WINDOWS_DOMAIN_POLICY','AUTH');
  const grant=JSON.parse(read('security/development-grant.json',2048));
  const config=JSON.parse(read('config/service.json',2048));
  shape(config,['purpose','deployment','dbId','probeId','expectedCatalog']);
  need(config.purpose==='WINDOWS_DEV' && config.deployment.platform==='windows' &&
    config.deployment.vmId===binding.vmId && config.deployment.nodeId===binding.nodeId &&
    proof.SessionId===installed.sessionId && uuid(installed.agentInstanceId) &&
    grant.scope==='windows-dev' && grant.kind==='PERMANENT' && grant.ownerSid===clientSid &&
    grant.deploymentId===binding.deploymentId && grant.vmId===binding.vmId &&
    grant.production===false,'WINDOWS_BUSINESS_BINDING','AUTH');

  const tree=path.dirname(root);
  const host=openWindowsAuthority(root,binding,clientSid);
  let journal,store,projects;
  try {
    requireWindowsDevelopmentGrant(host.db,host.pin,grant);
    journal=new Authority(config,files(tree,'windows').anchor);
    store=new TaskStore({...config,root:tree,journal,owner:journal.owner,checkpoint:journal.checkpoint},
      sid=>sid===clientSid?sid:null);
    projects=new ProjectStore(path.join(root,'state','project-v2.sqlite'),store,clientSid);
  } catch(error) {
    try {projects?.close(); store?.close(); journal?.close();} finally {host.db.close();}
    throw error;
  }
  const generation=(proof.EnvironmentId??installed.sessionId).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5');
  let live=null, ready=false, failure=null, cleanup=null, finalResult=null, supervisorError=null;
  const token=installed.handoffInvocation;
  need(/^[0-9a-f]{32}$/.test(token),'WINDOWS_HANDOFF','AUTH');
  const link=()=>live.generation+'.'+live.sessionId;
  const guard=op=>requireTurn('windows',op,token,link());
  let released=false,deliveryPending=false;
  let streams=null;
  let acceptance=null;
  let stopping=false;
  const offers=new Map();
  const controls=sessionControls();
  const permitDigest=digest(grant);
  function valid() {
    const permit=host.db.prepare('SELECT digest,revokedAt FROM grants WHERE id=?').get(grant.id);
    return ready && !failure && !stopping && live && permit?.digest===permitDigest && permit.revokedAt===null &&
      windowsSessionActive(host.db,host.pin,live);
  }
  function spent() {
    return !persistent && live && host.db.prepare('SELECT 1 FROM consumed WHERE generation=?').get(live.generation)!==undefined;
  }
  function requireDomain(token) {
    if (!persistent) return;
    need(verifyWindowsDomainToken(token,installed.domainSha256),'WINDOWS_DOMAIN_REQUIRED','AUTH');
  }
  function accepting(snapshot=store.inspect()) {
    return ownerEnabled() && valid() && !spent() && !snapshot.slot && !snapshot.queued.length &&
      (!persistent || windowsRuntimeSession(host.db,live.generation)?.action==='OPEN');
  }
  function streamsValid(){
    return valid() && streams?.ready===true && windowsRuntimeSession(host.db,live.generation)?.action==='OPEN';
  }
  const transport=windowsTaskLink(key,{generation,agentInstance:installed.agentInstanceId,owner:journal.owner},projects,
    persistent?{host:()=>streams,live:()=>({...live,environmentId:proof.EnvironmentId}),binding,active:streamsValid}:null);
  function revokeStreams(task){
    for(const [id,offer] of offers)if(!task||offer.task===task){
      offer.cancelled=true;
      streams?.cancel(id);
    }
    transport.abort(task);
  }
  function block(reason, bind=false) {
    if(failure)return;
    if(live && released){try{guard('block');}catch{}}
    failure=reason;
    ready=false;
    revokeStreams();
    if(live){
      if(bind && !acceptanceRecord){
        try { return invalidateWindowsSession(host.db,host.pin,live,Date.now(),{invocation:token,reason}); }
        catch { failure='WINDOWS_BIND_EVIDENCE_UNAVAILABLE'; } // Still close admission if recording failed.
      }
      invalidateWindowsSession(host.db,host.pin,live);
    }
  }
  let resultRead=null;
  async function rpc(op, q, budgetMs, recoveryEnd=Infinity) {
    resultRead=null;
    if (op==='hello') {
      const status=observe();
      need(live && status.state==='GUEST_AUTHENTICATED' && status.agentInstanceId===installed.agentInstanceId,
        'WINDOWS_GUEST_BINDING','PEER');
      return {identity:{agentInstanceId:installed.agentInstanceId,bootId:live.bootId},
        observation:{power:'RUNNING',agentHealth:'HEALTHY',offline:true,capacity:true,exclusive:true}};
    }
    if (op==='run') {
      need(ownerEnabled()&&valid(),'WINDOWS_GRANT_INVALID','AUTH');
      return transport.run(q.binding,q.input);
    }
    if (op==='cancel') return transport.cancel(q.binding);
    if (op==='queryExecution') {
      resultRead={op,attempt:q.binding.attemptId,stage:'RESULT_RPC'};
      const observed=await transport.result(q.binding,budgetMs);
      resultRead.status=observed.status;
      resultRead.supervisor=observed.meta?.error;
      resultRead.stage='RESULT_METADATA';
      if(observed.meta?.error)supervisorError=observed.meta.error;
      return {status:observed.status==='PRESENT'?'FINISHED':
        observed.status==='IN_PROGRESS'?'IN_PROGRESS':'UNKNOWN',executionPhase:observed.meta?.executionPhase};
    }
    if (op==='queryResult') {
      resultRead={op,attempt:q.binding.attemptId,stage:'RESULT_RPC'};
      const observed=await transport.result(q.binding,budgetMs);
      resultRead.status=observed.status;
      resultRead.supervisor=observed.meta?.error;
      resultRead.stage='RESULT_METADATA';
      if(observed.meta?.error)supervisorError=observed.meta.error;
      const executionPhase=observed.meta?.executionPhase;
      if(observed.status!=='PRESENT')return {status:observed.status,executionPhase};
      const {compile,run,stdout,stderr,files:declared}=observed.meta;
      const last=run.state==='NOT_RUN'?compile:run;
      const manifest=declared.map(file=>file.size===null?{path:file.path,missing:true}:
        {path:file.path,external:true,size:file.size,sha256:file.sha256});
      const body={targetBinding:q.binding,execution:last.state,exitCode:last.exitCode,reason:last.state,
        stdout,stderr,files:manifest,stages:{compile,run}};
      const transferAt=performance.now();
      resultRead.stage='RESULT_TRANSFER';
      await transport.receive(q.binding,manifest,digest(body),recoveryEnd);
      need(performance.now()<recoveryEnd,'RECONCILIATION_DEADLINE','PEER');
      resultRead=null;
      const artifactTransferMs=Math.round(performance.now()-transferAt);
      finalResult={attempt:q.binding.attemptId,digest:digest(body)};
      return {status:'PRESENT',body,executionPhase,artifactTransferMs};
    }
    if (op==='ackArtifacts') {
      need(finalResult?.attempt===q.binding.attemptId&&finalResult.digest===q.resultDigest,
        'WINDOWS_ARTIFACT_ACK','PEER');
      cleanup={...q};
      return {status:'STORED'};
    }
    if (op==='finalize'||op==='queryCleanupReceipt') {
      if(!cleanup||cleanup.cleanupOpId!==q.cleanupOpId||digest(cleanup.binding)!==digest(q.binding))
        return {status:'ABSENT'};
      const deadline=performance.now()+(budgetMs??30000);
      const remaining=()=>Math.floor(deadline-performance.now());
      let response=await (op==='finalize'?requestWindowsCleanup(transport,q.binding,persistent,remaining):transport.queryCleanup(q.binding,remaining()));
      while(op==='finalize'&&response.status==='IN_PROGRESS'&&remaining()>400){
        await sleep(400);
        const left=remaining();
        if(left<=0)break;
        response=await transport.queryCleanup(q.binding,left);
      }
      if(response.meta?.error)supervisorError=response.meta.error;
      const meta=response.meta;
      if(response.status!=='PRESENT'||!meta||(persistent ? meta.removed!==false ||
        meta.taskContentsCleared!==true || meta.workVolumeRetained!==true : meta.removed!==true))return {status:'UNRESOLVED'};
      return {status:'PRESENT',body:{receiptVersion:persistent?2:1,receiptId:cleanup.cleanupOpId,cleanupOpId:cleanup.cleanupOpId,
        targetBinding:cleanup.binding,manifestDigest:cleanup.manifestDigest,resultDigest:cleanup.resultDigest,
        startedAt:response.meta.startedAt,endedAt:response.meta.endedAt,supervisorId:cleanup.binding.attemptId,
        processesZero:true,workspaceRemoved:!persistent,protectedRootVerified:true,success:true,error:null,source:'WINDOWS_JOB_OBJECT',
        ...(persistent?{taskContentsCleared:true,workVolumeRetained:true}:{})}};
    }
    throw Object.assign(new Error('Unsupported Windows job operation'),{code:'WINDOWS_RPC_OPERATION'});
  }
  rpc.readDiagnostic=(binding,error)=>windowsReadDiagnostic(binding,resultRead,error,live);
  rpc.platform='windows';
  rpc.live=true;
  rpc.handoff=()=>handoff('windows','check',token,link());
  rpc.onIdle=async()=>{
    if(!deliveryPending||released||!ownerEnabled()||!streamsValid()||offers.size||transport.activeTransfers())return;
    const health=observe();
    if(health.state!=='GUEST_AUTHENTICATED'||health.agentInstanceId!==installed.agentInstanceId)return;
    if(!delivered(projects,store.inspect())){deliveryPending=false;return;}
    if(handoff('windows','idle',token,link())==='OK'){released=true;deliveryPending=false;}
  };
  rpc.currentOnly=true;
  rpc.block=block;
  rpc.progress=(event,reason)=>{ if(event==='QUARANTINED')block(reason); };
  rpc.budget={rpc:11000,interval:250,executionGrace:30000,cleanup:30000,recovery:30000};
  rpc.reconnect=async binding => {
    const {identity}=await rpc('hello');
    need(identity.agentInstanceId===binding.agentInstanceId&&identity.bootId===binding.bootId&&
      windowsSessionActive(host.db,host.pin,live),'WINDOWS_SESSION_CHANGED','EVIDENCE');
  };
  rpc.upload=(jobId,input,active)=>transport.upload(jobId,input,()=>active()&&valid());
  function permitWork(){
    if(ownerEnabled())return valid();
    if(ready)cancelWork();
    return false;
  }
  const scheduler=new Scheduler(store,rpc,undefined,permitWork);
  function cancelWork(){
    // Only stop external offers here. Aborting the internal result stream
    // before its ACK could prevent trusted finalization.
    for(const [id,offer] of offers)if(!offer.cancelled){
      offer.cancelled=true;
      streams.cancel(id);
    }
    scheduler.cancelForOwner(clientSid,id=>{
      transport.abort(id);
      projects.discardInput(id);
    });
  }
  function ownerClosing(){
    if(!ready||!persistent||ownerEnabled())return;
    cancelWork();
    const view=store.inspect();
    if(view.slot||view.queued.length||offers.size||transport.activeTransfers()||!valid())return;
    if(windowsRuntimeSession(host.db,live.generation)?.action==='OPEN'){
      projects.sweep(true);
      controlWindowsRuntime(host.db,host.pin,live,'RELEASE');
    }
  }
  let startup, closingTimer, closingAt=0, uploadActivity=0;
  function settleClosing() {
    const runtime=live?windowsRuntimeSession(host.db,live.generation):null;
    if (!ready || !runtime || runtime.action!=='RELEASE') return;
    if (!closingAt) closingAt=Date.now();
    const snapshot=store.inspect();
    for (const id of new Set([...snapshot.queued,...(snapshot.active?[snapshot.active.jobId]:[])]))
      store.cancel(clientSid,id);
    projects.sweep();
    if (snapshot.slot || snapshot.queued.length || Date.now()-closingAt<15000) return;
    for (const row of projects.db.prepare("SELECT job FROM uploads WHERE sid=? AND job IS NOT NULL AND phase<>'RELEASED'").all(clientSid))
      projects.local({action:'abandon',id:row.job},valid());
  }
  function retireOffer(id){
    offers.delete(id);
    return streams.remove(id).catch(error=>block(error.code??'PACKAGE_SPOOL_CLEANUP'));
  }
  function armInput(current){
    const parsed=projects.packageInput(current.uploadId),{meta,request,requestDigest,row}=parsed;
    if(row.phase==='SEALED')return current;
    need(row.phase==='OPEN'&&streamsValid(),'WINDOWS_ADMISSION_CLOSED');
    const existing=[...offers.values()].find(o=>o.task===row.id&&o.direction==='input');
    if(existing&&!existing.cancelled)return {...current,permit:existing.permit};
    need(!offers.size,'PACKAGE_HARNESS_BUSY');
    const ticket=issueTicket(binding,{...live,environmentId:proof.EnvironmentId},
      {taskId:row.id,packageId:meta.packageId,requestId:meta.streamRequestId,direction:'input',
        size:request.project.size,sha256:request.project.sha256,bindingDigest:requestDigest});
    const id=ticket.transferId;
    const permit=streams.register('harness',ticket);
    const offer={id,task:row.id,direction:'input',permit,state:'arming',cancelled:false};
    offers.set(id,offer);
    offer.finished=(async()=>{
      const current=()=>streamsValid()&&!offer.cancelled&&accepting();
      const sealed=await streams.wait(id,current);
      await importInput(projects,row.id,sealed,request,current);
      need(current(),'PACKAGE_SESSION_CLOSED');
      projects.prepareCommit(row.id);
      offer.state='imported';
    })().catch(error=>{offer.state='failed';offer.code=error.code??'PACKAGE_INPUT_FAILED';})
      .finally(()=>retireOffer(id));
    return {...current,permit};
  }
  function offerResult(jobId){
    need(streamsValid()&&!offers.size,'PACKAGE_HARNESS_BUSY');
    const {job,result,receipt,delivery}=store.get(clientSid,jobId);
    need(job.phase==='CLOSED'&&!job.disputed&&!delivery&&receipt?.success===true&&result?.targetBinding.jobId===jobId&&
      result.files.some(f=>!f.missing),'ARTIFACT_NOT_READY');
    const parsed=projects.packageInput(jobId);
    const attemptId=result.targetBinding.attemptId, resultDigest=digest(result);
    const packageId=resultPackageId(attemptId,resultDigest);
    const jobData={taskId:jobId,requestId:parsed.meta.streamRequestId,packageId,attemptId,
      direction:'result',bindingDigest:resultDigest};
    const {bytes}=buildResultHeader(attemptId,resultDigest,result.files);
    const planned=(function*(){
      yield bytes;
      for(const f of result.files)if(!f.missing)yield* projects.packageArtifactBytes(result.targetBinding,f);
    })();
    const draft=issueTicket(binding,{...live,environmentId:proof.EnvironmentId},jobData);
    const id=draft.transferId;
    const offer={id,task:jobId,direction:'result',state:'arming',cancelled:false};
    offers.set(id,offer);
    offer.finished=(async()=>{
      const current=()=>ownerEnabled()&&streamsValid()&&!offer.cancelled;
      const sealed=await spoolPackage(streams.file(id),planned,4+B.header+B.output,current);
      need(current(),'PACKAGE_SESSION_CLOSED');
      offer.permit=streams.register('harness',{...draft,...sealed});
      await streams.wait(id,current);
      offer.state='sent';
    })().catch(error=>{offer.state='failed';offer.code=error.code??'PACKAGE_RESULT_FAILED';})
      .finally(()=>retireOffer(id));
    return {transferId:id,attemptId,packageId,resultDigest};
  }
  return {
    begin(){
      startup=(async()=>{
        need(!stopping,'WINDOWS_START_CANCELLED','PEER');
        if(persistent){
          streams=new WindowsStreamHost(root,clientSid);
          await streams.initialized();
        }
        need(!stopping,'WINDOWS_START_CANCELLED','PEER');
        const peer=await transport.identity();
        const status=observe();
        need(status.state==='GUEST_AUTHENTICATED' && status.agentInstanceId===installed.agentInstanceId,
          'WINDOWS_GUEST_BINDING','PEER');
        need(peer.status==='PRESENT' && peer.meta.bootId===windowsProofBootId(proof),'WINDOWS_BOOT_CHALLENGE','AUTH');
        need(!stopping,'WINDOWS_START_CANCELLED','PEER');
        if(acceptanceRecord){
          const reserved=windowsReservedAcceptance(host.db,host.pin,proof,
            {bootId:peer.meta.bootId,agentInstanceId:status.agentInstanceId,observedAt:status.observedAt});
          acceptance=openPackageAcceptance({record:acceptanceRecord,session:reserved,binding,streams,link:transport,root,
            current:()=>windowsAcceptanceReservationCurrent(host.db,host.pin,reserved),
            journal:packageAcceptanceJournal(root,acceptanceRecord,reserved)});
          try{await acceptance.awaitCompletion();}catch(error){await acceptance.cancel();throw error;}
          if(Object.hasOwn(acceptanceRecord,'DiagnosticCases'))return;
        }
        let final=status;
        if(acceptanceRecord){
          const fresh=await transport.identity();
          final=observe();
          need(final.state==='GUEST_AUTHENTICATED'&&final.agentInstanceId===installed.agentInstanceId,'WINDOWS_GUEST_BINDING','PEER');
          need(fresh.status==='PRESENT'&&fresh.meta.bootId===peer.meta.bootId,'WINDOWS_GUEST_BINDING','PEER');
        }
        need(!stopping,'WINDOWS_START_CANCELLED','PEER');
        live=markWindowsSessionReady(host.db,host.pin,proof,{vmId:binding.vmId,sessionId:proof.SessionId,
          bootId:peer.meta.bootId,agentInstanceId:final.agentInstanceId,observedAt:final.observedAt});
        try{guard('bind');}
        catch(error){
          if(persistent && ['HANDOFF_UNKNOWN','HANDOFF_FENCED'].includes(error.code)){
            // Only this exact call site can attest a failed pre-business bind.
            error.bindFailed=true;
            throw error;
          }
          if(!persistent||error.code!=='HANDOFF_CONTENDED')throw error;
          // No business can have been accepted. Drain the untouched session
          // through the existing RELEASE/G3 path without invalidating its disk.
          failure='HANDOFF_CONTENDED_BIND';
          controlWindowsRuntime(host.db,host.pin,live,'RELEASE');
          return;
        }
        projects.bindBoot(live.bootId);
        await scheduler.start(error=>block(error.code??'WINDOWS_SCHEDULER'));
        ready=true;
        if (persistent) closingTimer=setInterval(()=>{
          try {
            if(!streams.ready)block('PACKAGE_HOST_UNAVAILABLE');
            else if(!streamsValid()||(offers.size||transport.activeTransfers())&&
              observe().agentInstanceId!==installed.agentInstanceId)revokeStreams();
            ownerClosing();
            settleClosing();
          } catch (error) { if(error.code!=='BUSY')block(error.code??'WINDOWS_RELEASE'); }
        },500).unref();
      })().catch(async error=>{
        block(error.code??'WINDOWS_UNVERIFIED_START',error.bindFailed===true);
        try { if(acceptance&&!acceptance.done)await acceptance.cancel(); }
        finally { await streams?.close(); }
      }).catch(()=>{ /* The failure remains fenced; disposal still runs on service stop. */ });
    },
    status(){
      const snapshot=store.inspect();
      const enabled=ownerEnabled();
      return {acceptsDevelopmentJobs:enabled&&accepting(snapshot),persistentRuntime:persistent,
        project:{version:2,...(persistent?{packageStream:1}:{})},taskAuthorization:enabled&&valid()?'WINDOWS_DEV':'NONE',
        sessionGeneration:live?.generation??null,taskGrant:enabled&&valid()?{id:grant.id,sha256:permitDigest,
          generation:live.generation,sessionId:live.sessionId,bootId:live.bootId}:null,
        runtimeBlock:failure??(enabled?null:'OWNER_DISABLED'),supervisorError,queued:snapshot.queued.length,activeJobId:snapshot.active?.jobId??null};
    },
    handle(op,payload,request){
      requireDomain(payload.domainToken);
      if(op==='getResult'){
        const {job,result,receipt,closedAt}=store.get(clientSid,payload.id);
        return {...job,result,receipt,closedAt,temporaryProject:true,stdout:result?.stdout?.text??'',stderr:result?.stderr?.text??'',
          ...(persistent?{projectStream:1}:{}),
          ...(job.phase!=='CLOSED'?{health:{state:failure?'BLOCKED':observe().state,runtimeBlock:failure}}:{}),
          timingMs:job.phase==='CLOSED'?scheduler.timingFor(job.jobId):null,
          cleanupSucceeded:receipt?.success??null,cleanupReceipt:receipt};
      }
      if(op==='cancel'){
        const result=store.cancel(clientSid,payload.id);
        if(!result.attemptId)revokeStreams(payload.id);
        return result;
      }
      need(op==='project','WINDOWS_RPC_OPERATION');
      const project=unpackLocal(payload.data);
      if(project.action==='packageAcceptance'){
        need(!failure,failure??'WINDOWS_UNVERIFIED_START','AUTH');
        need(acceptanceRecord&&acceptance,'PACKAGE_ACCEPTANCE_NOT_ACTIVE','AUTH');
        return acceptance.handle(project);
      }
      if(!ownerEnabled()){
        need(['storage','status','release'].includes(project.action),'OWNER_DISABLED','AUTH');
      }
      if(project.action==='harnessSession') {
        need(persistent && valid(),'WINDOWS_SESSION_STALE','AUTH');
        if(project.command==='prepare'||project.command==='keep')guard('session');
        const action=controls.command(project,live.sessionId,
          next=>controlWindowsRuntime(host.db,host.pin,live,next));
        if(action!=='OPEN'){
          revokeStreams();
          const snapshot=store.inspect();
          for(const id of new Set([...snapshot.queued,...(snapshot.active?[snapshot.active.jobId]:[])]))
            store.cancel(clientSid,id);
          scheduler.wake();
        }
        return {sessionId:live.sessionId,bootId:live.bootId,environmentId:proof.EnvironmentId,state:action};
      }
      if(['begin','put','commit','streamStatus','streamResult','streamCancel'].includes(project.action)) {
        need(payload.grantId===grant.id&&payload.grantDigest===permitDigest,'WINDOWS_GRANT_INVALID','AUTH');
        need(live&&payload.generation===live.generation&&payload.sessionId===live.sessionId&&payload.bootId===live.bootId,
          'WINDOWS_SESSION_STALE','AUTH');
      }
      if(persistent && ['put','get'].includes(project.action))
        need(false,'PACKAGE_STREAM_REQUIRED','AUTH');
      if(project.action==='streamStatus'){
        shape(project,['action','transferId']);
        const offer=offers.get(project.transferId);
        need(offer&&!offer.cancelled&&streamsValid(),'PACKAGE_NOT_ARMED');
        const status=streams.status(project.transferId);
        if(offer.state==='failed')return {state:'failed',code:offer.code};
        return {state:status.state==='missing'?'arming':status.state,
          ...(offer.direction==='result'&&offer.permit?{permit:offer.permit}:{})};
      }
      if(project.action==='streamCancel'){
        shape(project,['action','transferId']);
        const offer=offers.get(project.transferId);
        if(offer)revokeStreams(offer.task);
        return {state:'CANCELLED'};
      }
      if(project.action==='streamResult'){
        shape(project,['action','id']);
        return offerResult(project.id);
      }
      if(project.action==='begin')need(ownerEnabled()&&(persistent?streamsValid():this.status().acceptsDevelopmentJobs)&&
        project.task?.platform==='windows','WINDOWS_ADMISSION_CLOSED','AUTH');
      if(project.action==='begin'||project.action==='commit'){
        need(valid()&&ownerEnabled()&&streamsValid(),'WINDOWS_ADMISSION_CLOSED','AUTH');
        guard(project.action==='begin'?'enter':'check');
        released=false;deliveryPending=false;
      }
      const submission=persistent && (project.action==='begin'||project.action==='commit');
      const instance=project.instance;
      if(submission && instance!==undefined){
        need(uuid(instance),'INVALID_FIELDS');
        delete project.instance;
      }
      if(project.action==='commit'){
        const current=projects.local({action:'status',uploadId:project.uploadId},false);
        if(current.jobId) {
          need(persistent && valid(),'WINDOWS_ADMISSION_CLOSED','AUTH');
          return current;
        }
        need(accepting(),'WINDOWS_ADMISSION_CLOSED','AUTH');
        if(persistent)need(projects.packageInput(project.uploadId).row.phase==='SEALED','PACKAGE_NOT_SEALED');
        projects.prepareCommit(project.uploadId);
        consumeWindowsSubmission(host.db,binding,clientSid,host.pin.dbId,{scope:'windows-dev',...binding,
          generation:payload.generation,sessionId:payload.sessionId,bootId:payload.bootId,grantId:payload.grantId,
          grantDigest:payload.grantDigest,requestId:request.requestId,requestDigest:current.requestDigest,expires:request.deadlineUtc},
          Date.now(),persistent?project.uploadId:null,persistent);
      }
      const result=projects.local(project,['begin','put'].includes(project.action)?accepting():valid(),
        persistent&&(project.action==='begin'?{requestId:request.requestId}:true));
      if(submission)controls.submitted(instance);
      if(persistent && (project.action==='begin'||project.action==='put') && Date.now()-uploadActivity>10000) {
        uploadActivity=Date.now();
        controlWindowsRuntime(host.db,host.pin,live,'OPEN',uploadActivity);
      }
      if(project.action==='commit')scheduler.wake();
      if(project.action==='release'&&result.reason==='DELIVERED'&&!released){
        deliveryPending=true;
        scheduler.wake();
      }
      if(persistent&&project.action==='begin'&&!result.jobId)return armInput(result);
      return result;
    },
    async close(){
      stopping=true;
      clearInterval(closingTimer);
      ready=false;
      if(acceptance&&!acceptance.done)await acceptance.cancel();
      revokeStreams();
      try {
        await startup;
        ready=false;
        if(live)invalidateWindowsSession(host.db,host.pin,live);
        await scheduler.stop();
      } finally {
        await Promise.allSettled([...offers.values()].map(o=>o.finished));
        await streams?.close();
        projects.close();store.close();journal.close();host.db.close();
      }
    }
  };
}

export function windowsReadDiagnostic(binding,read,error,live){
  const safe=value=>typeof value==='string'&&/^[A-Z][A-Z0-9_]{1,63}$/.test(value)?value:null;
  const r=read?.attempt===binding.attemptId?read:null;
  const supervisor=['WINDOWS_VOLUME_PROCESS','WINDOWS_VOLUME_TIMEOUT','WINDOWS_VOLUME_IDENTITY',
    'WINDOWS_TASK_PROFILE','WORKSPACE_VOLUME','WORKSPACE_NOT_EMPTY','WINDOWS_NATIVE_START_FAILURE',
    'WINDOWS_SUPERVISOR_FAULT','WINDOWS_SUPERVISOR_CANCELLED'].includes(r?.supervisor)?r.supervisor:null;
  return {operation:r?.op??null,stage:r?.stage??null,code:safe(error.code)??'UNCLASSIFIED',
    category:safe(error.category),status:['PRESENT','IN_PROGRESS','UNKNOWN','UNRESOLVED','REFUSED'].includes(r?.status)?r.status:null,supervisor,
    generation:live?.generation??null,sessionId:live?.sessionId??null};
}
