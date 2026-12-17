import { setTimeout as wait } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { RecoveryManager, finalize } from './recovery-manager.mjs';
import { requireThat } from './task-model.mjs';

const preflight = {power:'RUNNING',agentHealth:'HEALTHY',offline:true,capacity:true,exclusive:true};
export class Scheduler {
  #loop;
  #stopping = false;
  #wake;
  #timing;
  constructor(store, rpc, fault = () => {}, canConsume = () => true) {
    this.canConsume = canConsume;
    this.store = store;
    this.rpc = rpc;
    this.fault = fault;
    this.recovery = new RecoveryManager(store,rpc);
  }
  async start(fatal) {
    requireThat(!this.#loop && !this.#stopping,'ALREADY_STARTED');
    if(!this.rpc.live)await this.rpc('hello');
    await this.recovery.startup();
    this.#loop = this.#consume().catch(fatal);
  }
  wake() { this.#wake?.(); }
  // Only the service's bound principal may be used. Cancellation never
  // manufactures a terminal result or releases an execution slot.
  cancelForOwner(sid,discard){
    const {queued,active}=this.store.inspect();
    const ids=[...queued];
    if(active&&active.phase!=='CLOSED'&&active.cancel==='NONE')ids.push(active.jobId);
    for(const id of ids){
      const job=this.store.cancel(sid,id);
      if(!job.attemptId)discard(id);
    }
    if(ids.length)this.wake();
  }
  timingFor(jobId) {
    return this.#timing && this.#timing.jobId === jobId ? {...this.#timing.stages} : null;
  }
  async stop() {
    this.#stopping = true;
    this.wake();
    await this.#loop;
  }
  #pause(ms) {
    return new Promise(resolve=>{
      const done=()=>{clearTimeout(timer);this.#wake=null;resolve();};
      const timer=setTimeout(done,ms);
      this.#wake=done;
    });
  }
  async #consume() {
    const s = this.store;
    const observe = observation => this.rpc.platform === 'windows' ?
      s.observeWindows(observation) : s.observeLinux(observation);
    while (!this.#stopping) {
      const {slot,node,queued} = s.inspect();
      if(!slot && !queued.length && (this.canConsume()||this.rpc.drainIdle?.()) && !['QUARANTINED','MAINTENANCE'].includes(node.eligibility)){
        await this.rpc.onIdle?.();
        if(this.#stopping)break;
      }
      if (slot || ['QUARANTINED','MAINTENANCE'].includes(node.eligibility) || !queued.length || !this.canConsume()) {
        await this.#pause(500);
        continue;
      }
      let peer;
      const head=queued[0];
      // Only the Linux project transport owns this pre-intent policy.
      const capacity=this.rpc.capacity;
      const until=capacity&&s.capacityDeadline(head);
      const expire=()=>{
        s.interruptQueued(head);
        capacity.clear();
        capacity.discardQueued(head);
        this.rpc.progress?.('INTERRUPTED_BEFORE_RUN','CAPACITY_TIMEOUT',0);
      };
      if(until && Date.now()>=until){expire();continue;}
      const preflightAt = performance.now();
      try {
        peer=await this.rpc('hello');
      }catch(e){
        if(!this.rpc.live || e.category==='STORAGE')throw e;
        if(this.rpc.drainIdle?.()&&this.rpc.ownerOffBeforeStart?.()){
          capacity?.clear();
          continue;
        }
        if(capacity&&e.code==='CAPACITY_WAIT'&&e.category==='PEER'){
          if(this.#stopping||s.inspect().queued[0]!==head){capacity.clear();continue;}
          const end=until??Date.now()+this.rpc.budget.boot;
          if(!until)s.waitCapacity(head,end);
          if(Date.now()>=end){expire();continue;}
          this.rpc.progress?.('WAITING_RESOURCES',e.code,0);
          await this.#pause(Math.min(1000,end-Date.now()));
          continue;
        }
        observe({power:'UNKNOWN',agentHealth:'UNAVAILABLE',offline:false,capacity:false,exclusive:false});
        this.recovery.report.reason=e.code??'PREFLIGHT_UNAVAILABLE';
        if(!capacity&&e.code==='CAPACITY_WAIT'){
          this.rpc.progress?.('WAITING_RESOURCES',e.code,0);
          await wait(1000);
          continue;
        }
        this.rpc.block(this.recovery.report.reason);
        return;
      }
      if (this.#stopping) return;
      if(capacity){
        if(s.inspect().queued[0]!==head){capacity.clear();continue;}
        if(until&&Date.now()>=until){expire();continue;}
      }
      const guestReadyMs = Math.round(performance.now() - preflightAt);
      if(this.rpc.live){
        if(!this.canConsume() || !s.inspect().queued.length)continue;
        observe(peer.observation);
        peer=peer.identity;
      }else s.observeFixture(preflight);
      if(this.rpc.live && !this.canConsume())continue;
      const claim = s.claim();
      if (!claim) { await wait(100); continue; }
      const timing = {guestReadyMs};
      this.#timing = {jobId:claim.jobId,stages:timing};
      this.fault('claim');
      s.prepare(claim);
      const input = s.readInput(claim);
      if(input.request.version===2){
        const active=()=>!this.#stopping&&this.canConsume()&&s.inspect().slot?.workerClaimId===claim.workerClaimId;
        try{
          const uploadAt = performance.now();
          await this.rpc.upload(claim.jobId,input,active);
          timing.guestUploadMs = Math.round(performance.now() - uploadAt);
          if(!active()){if(!s.inspect().slot)continue;throw Error('TRANSFER_PAUSED');}
          // Do not let a capacity wait age the trusted guest observation.
          // Re-read the same peer after every wait; retain the 30 s intent fence.
          const until=performance.now()+150000;
          for(;;){
            const recheckAt = performance.now();
            const fresh=await this.rpc('hello');
            timing.guestRecheckMs = Math.round(performance.now() - recheckAt);
            if(fresh.identity.bootId!==peer.bootId||fresh.identity.agentInstanceId!==peer.agentInstanceId)
              throw Object.assign(Error('SESSION_CHANGED'),{code:'SESSION_CHANGED'});
            if(!active())throw Error('TRANSFER_PAUSED');
            observe(fresh.observation);
            if(!this.rpc.handoff || this.rpc.handoff()==='OK')break;
            do{
              if(!active())throw Error('TRANSFER_PAUSED');
              if(performance.now()>=until)throw Object.assign(Error('HANDOFF_UNRESOLVED'),{code:'HANDOFF_UNRESOLVED'});
              await wait(1200);
            }while(active()&&this.rpc.handoff()!=='OK');
            if(!active())throw Error('TRANSFER_PAUSED');
          }
        }catch(e){
          if(e.category==='STORAGE'||e.category==='STATE')throw e;
          if(capacity&&e.code==='CAPACITY_WAIT'&&e.category==='PEER'){
            // The claim cannot be queued again after a transfer. No run was sent.
            if(s.inspect().slot)s.interruptPreparing(claim);
            capacity.clear();
            this.rpc.progress?.('INTERRUPTED_BEFORE_RUN',e.code,0);
            continue;
          }
          if(!s.inspect().slot)continue;
          this.rpc.block(e.code??'UPLOAD_UNRESOLVED');
          this.rpc.progress?.('TRANSFER_BLOCKED',e.code??'UNCERTAIN',0);
          return;
        }finally{
          // Cancel may have won during any await, including the last seal.
          if(capacity&&!s.inspect().slot&&!this.#stopping&&(this.canConsume()||this.rpc.drainIdle?.())){
            await capacity.discard(claim.jobId);
          }
        }
      }
      if(input.request.version!==2 && this.rpc.handoff && this.rpc.handoff()!=='OK'){
        this.rpc.block('HANDOFF_UNRESOLVED');return;
      }
      const {token,binding} = s.intent(claim,peer);
      this.fault('intent');
      try {
        const response = await this.rpc('run',{binding,input});
        if(response.status==='NOT_SENT' && this.rpc.runNotSent===true){
          s.notSent(token,response.receipt);
          continue;
        }
        this.fault('sent');
        requireThat(response.status === 'ACCEPTED','RUN_UNCERTAIN','PEER');
        s.running(token);
        const end = performance.now() + input.request.timeoutSeconds*1000 + (this.rpc.budget?.executionGrace??800);
        while (!this.#stopping) {
          const j = s.inspect().active;
          if (j.cancel === 'REQUESTED') {
            let status;
            try {
              status = (await this.rpc('cancel',{binding,cancelOpId:j.cancelOpId})).status;
            } catch (e) {
              if (e.code === 'STALE_GRANT') throw e;
              status = 'UNKNOWN';
            }
            s.cancelReply(token,j.cancelOpId,status);
          }
          requireThat(performance.now()<end,'RUN_DEADLINE','PEER');
          const reply = await this.rpc('queryResult',{binding});
          if(this.rpc.platform==='windows' && reply.executionPhase)
            s.observeWindowsProgress(token,reply.executionPhase);
          if (reply.status === 'IN_PROGRESS') { await wait(this.rpc.budget?.interval??70); continue; }
          requireThat(reply.status === 'PRESENT','RESULT_ABSENT','PEER');
          if(reply.artifactTransferMs!==undefined)timing.guestArtifactMs=reply.artifactTransferMs;
          const saved = s.result(token,reply.body);
          this.fault('result');
          if (saved.phase === 'CLOSED') break;
          const clean = s.cleanupIntent(token);
          this.fault('cleanIntent');
          const cleanupAt = performance.now();
          const until=this.rpc.live?performance.now()+this.rpc.budget.cleanup:Infinity;
          const receipt = await finalize(this.rpc,binding,clean,until);
          s.receipt(token,receipt);
          timing.taskCleanupMs = Math.round(performance.now() - cleanupAt);
          break;
        }
      } catch (e) {
        if (e.category === 'STORAGE' || e.category === 'STATE' || e.code === 'STALE_GRANT') throw e;
        if (e.code === 'DEADLINE') this.fault('lost');
        const active = s.inspect().active;
        if (active && active.phase !== 'CLOSED') {
          if (active.phase !== 'RECONCILING') s.uncertain(token);
          await this.recovery.reconcile();
        }
      }
    }
  }
}
