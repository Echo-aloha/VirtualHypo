import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {setTimeout as sleep} from 'node:timers/promises';
import {requireThat as need, shape, digest, uuid} from './task-model.mjs';
import {Authority, files} from './service-storage.mjs';
import {TaskStore} from './task-store.mjs';
import {ProjectStore} from './project-store.mjs';
import {Scheduler} from './scheduler.mjs';
import {consumeWindowsSubmission, invalidateWindowsSession, markWindowsSessionReady, openWindowsAuthority, requireWindowsDevelopmentGrant,
  windowsSessionActive} from './windows-authority.mjs';
import {windowsTaskLink} from './windows-task-link.mjs';
import {unpackLocal} from './e-profile.mjs';

// Only the existing Windows Controller opens this backend. The installer
// publishes the session record after the guest supervisor and bridge exist.
export function openWindowsBusiness({root,key,binding,clientSid,read,observe}) {
  let installed;
  try { installed=JSON.parse(read('security/business.json',4096)); }
  catch(error){ if(error.code==='ENOENT')return null; throw error; }
  shape(installed,['sessionId','agentInstanceId']);
  const proof=JSON.parse(read('security/g1.json',32768).toString('utf8').replace(/^\uFEFF/,''));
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
  const generation=installed.sessionId.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5');
  const transport=windowsTaskLink(key,{generation,agentInstance:installed.agentInstanceId,owner:journal.owner},projects);
  let live=null, ready=false, failure=null, cleanup=null, finalResult=null, supervisorError=null;
  const permitDigest=digest(grant);
  function valid() {
    const permit=host.db.prepare('SELECT digest,revokedAt FROM grants WHERE id=?').get(grant.id);
    return ready && !failure && live && permit?.digest===permitDigest && permit.revokedAt===null &&
      windowsSessionActive(host.db,host.pin,live);
  }
  function spent() {
    return live && host.db.prepare('SELECT 1 FROM consumed WHERE generation=?').get(live.generation)!==undefined;
  }
  function block(reason) {
    failure=reason;
    ready=false;
    if(live)invalidateWindowsSession(host.db,host.pin,live);
  }
  async function rpc(op, q, budgetMs) {
    if (op==='hello') {
      const status=observe();
      need(live && status.state==='GUEST_AUTHENTICATED' && status.agentInstanceId===installed.agentInstanceId,
        'WINDOWS_GUEST_BINDING','PEER');
      return {identity:{agentInstanceId:installed.agentInstanceId,bootId:live.bootId},
        observation:{power:'RUNNING',agentHealth:'HEALTHY',offline:true,capacity:true,exclusive:true}};
    }
    if (op==='run') {
      need(valid(),'WINDOWS_GRANT_INVALID','AUTH');
      return transport.run(q.binding,q.input);
    }
    if (op==='cancel') return transport.cancel(q.binding);
    if (op==='queryExecution') {
      const observed=await transport.result(q.binding,budgetMs);
      if(observed.meta?.error)supervisorError=observed.meta.error;
      return {status:observed.status==='PRESENT'?'FINISHED':
        observed.status==='IN_PROGRESS'?'IN_PROGRESS':'UNKNOWN',executionPhase:observed.meta?.executionPhase};
    }
    if (op==='queryResult') {
      const observed=await transport.result(q.binding,budgetMs);
      if(observed.meta?.error)supervisorError=observed.meta.error;
      const executionPhase=observed.meta?.executionPhase;
      if(observed.status!=='PRESENT')return {status:observed.status,executionPhase};
      const {compile,run,stdout,stderr,files:declared}=observed.meta;
      const last=run.state==='NOT_RUN'?compile:run;
      const manifest=declared.map(file=>file.size===null?{path:file.path,missing:true}:
        {path:file.path,external:true,size:file.size,sha256:file.sha256});
      const transferAt=performance.now();
      await transport.receive(q.binding,manifest);
      const artifactTransferMs=Math.round(performance.now()-transferAt);
      const body={targetBinding:q.binding,execution:last.state,exitCode:last.exitCode,reason:last.state,
        stdout,stderr,files:manifest,stages:{compile,run}};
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
      let response=await (op==='finalize'?transport.finalize(q.binding,remaining()):transport.queryCleanup(q.binding,remaining()));
      while(op==='finalize'&&response.status==='IN_PROGRESS'&&remaining()>400){
        await sleep(400);
        const left=remaining();
        if(left<=0)break;
        response=await transport.queryCleanup(q.binding,left);
      }
      if(response.meta?.error)supervisorError=response.meta.error;
      if(response.status!=='PRESENT'||response.meta?.removed!==true)return {status:'UNRESOLVED'};
      return {status:'PRESENT',body:{receiptVersion:1,receiptId:cleanup.cleanupOpId,cleanupOpId:cleanup.cleanupOpId,
        targetBinding:cleanup.binding,manifestDigest:cleanup.manifestDigest,resultDigest:cleanup.resultDigest,
        startedAt:response.meta.startedAt,endedAt:response.meta.endedAt,supervisorId:cleanup.binding.attemptId,
        processesZero:true,workspaceRemoved:true,protectedRootVerified:true,success:true,error:null,source:'WINDOWS_JOB_OBJECT'}};
    }
    throw Object.assign(new Error('Unsupported Windows job operation'),{code:'WINDOWS_RPC_OPERATION'});
  }
  rpc.platform='windows';
  rpc.live=true;
  rpc.currentOnly=true;
  rpc.block=block;
  rpc.progress=(event,reason)=>{ if(event==='QUARANTINED')block(reason); };
  rpc.budget={rpc:11000,interval:250,executionGrace:30000,cleanup:30000,recovery:30000};
  rpc.reconnect=async () => { await rpc('hello'); };
  rpc.upload=(jobId,input,active)=>transport.upload(jobId,input,()=>active()&&valid());
  const scheduler=new Scheduler(store,rpc,undefined,valid);
  let startup;
  return {
    begin(){
      startup=(async()=>{
        const peer=await transport.identity();
        const status=observe();
        need(status.state==='GUEST_AUTHENTICATED' && status.agentInstanceId===installed.agentInstanceId,
          'WINDOWS_GUEST_BINDING','PEER');
        need(peer.status==='PRESENT' && peer.meta.bootId===proof.BootChallenge,'WINDOWS_BOOT_CHALLENGE','AUTH');
        live=markWindowsSessionReady(host.db,host.pin,proof,{vmId:binding.vmId,sessionId:proof.SessionId,
          bootId:peer.meta.bootId,agentInstanceId:status.agentInstanceId,observedAt:status.observedAt});
        projects.bindBoot(live.bootId);
        await scheduler.start(error=>block(error.code??'WINDOWS_SCHEDULER'));
        ready=true;
      })().catch(error=>block(error.code??'WINDOWS_UNVERIFIED_START'));
    },
    status(){
      const snapshot=store.inspect();
      return {acceptsDevelopmentJobs:valid()&&!spent()&&!snapshot.slot&&!snapshot.queued.length,
        project:{version:2},taskAuthorization:valid()?'WINDOWS_DEV':'NONE',
        sessionGeneration:live?.generation??null,taskGrant:valid()?{id:grant.id,sha256:permitDigest,
          generation:live.generation,sessionId:live.sessionId,bootId:live.bootId}:null,
        runtimeBlock:failure,supervisorError,queued:snapshot.queued.length,activeJobId:snapshot.active?.jobId??null};
    },
    handle(op,payload,request){
      if(op==='getResult'){
        const {job,result,receipt,closedAt}=store.get(clientSid,payload.id);
        return {...job,result,receipt,closedAt,temporaryProject:true,stdout:result?.stdout?.text??'',stderr:result?.stderr?.text??'',
          timingMs:job.phase==='CLOSED'?scheduler.timingFor(job.jobId):null,
          cleanupSucceeded:receipt?.success??null,cleanupReceipt:receipt};
      }
      if(op==='cancel')return store.cancel(clientSid,payload.id);
      need(op==='project','WINDOWS_RPC_OPERATION');
      const project=unpackLocal(payload.data);
      if(['begin','put','commit'].includes(project.action)) {
        need(payload.grantId===grant.id&&payload.grantDigest===permitDigest,'WINDOWS_GRANT_INVALID','AUTH');
        need(live&&payload.generation===live.generation&&payload.sessionId===live.sessionId&&payload.bootId===live.bootId,
          'WINDOWS_SESSION_STALE','AUTH');
      }
      if(project.action==='begin')need(this.status().acceptsDevelopmentJobs&&project.task?.platform==='windows','WINDOWS_ADMISSION_CLOSED','AUTH');
      if(project.action==='commit'){
        need(valid()&&live,'WINDOWS_ADMISSION_CLOSED','AUTH');
        const current=projects.local({action:'status',uploadId:project.uploadId},false);
        consumeWindowsSubmission(host.db,binding,clientSid,host.pin.dbId,{scope:'windows-dev',...binding,
          generation:payload.generation,sessionId:payload.sessionId,bootId:payload.bootId,grantId:payload.grantId,
          grantDigest:payload.grantDigest,requestId:request.requestId,requestDigest:current.requestDigest,expires:request.deadlineUtc});
      }
      const result=projects.local(project,valid());
      if(project.action==='commit')scheduler.wake();
      return result;
    },
    async close(){
      ready=false;
      try {
        await startup;
        ready=false;
        if(live)invalidateWindowsSession(host.db,host.pin,live);
        await scheduler.stop();
      } finally {projects.close();store.close();journal.close();host.db.close();}
    }
  };
}
