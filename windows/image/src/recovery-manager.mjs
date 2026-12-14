import { setTimeout as wait } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { requireThat } from './task-model.mjs';

export function cleanParams(binding, j) {
  const {cleanupOpId, resultDigest, manifestDigest} = j;
  return {binding, cleanupOpId, resultDigest, manifestDigest};
}
export async function finalize(call, binding, j, end=Infinity) {
  const invoke=(op,args)=>{
    const left=Math.floor(end-performance.now());
    requireThat(left>0,'CLEANUP_DEADLINE','PEER');
    return call(op,args,Number.isFinite(left)?left:undefined);
  };
  const params = cleanParams(binding,j);
  requireThat((await invoke('ackArtifacts',params)).status === 'STORED', 'ACK_UNKNOWN', 'PEER');
  const response = await invoke('finalize',params);
  requireThat(response.status === 'PRESENT', 'CLEANUP_UNKNOWN', 'PEER');
  return response.body;
}

// All uncertainty goes through this bounded readback path. No run verb is exposed here.
export class RecoveryManager {
  constructor(store, rpc) {
    this.store = store;
    this.rpc = rpc;
    this.report = {attempts:0, reason:'NONE'};
  }
  async startup() {
    const action = this.store.takeover(this.rpc.currentOnly === true);
    this.report.reason = action;
    this.rpc.progress?.('TAKEOVER',action,0);
    if (action === 'QUERY_ONLY') await this.reconcile();
    if(action==='MAINTENANCE_REQUIRED'&&this.rpc.currentOnly){
      const {token,binding,job}=this.store.pendingAttempt();
      if(!job.cleanupOpId||job.disputed||job.receiptDigest||job.verdict!=='INDETERMINATE')return;
      try{
        if(this.rpc.live)await this.rpc.reconnect(binding,performance.now()+this.rpc.budget.recovery);
        const r=await this.rpc('queryCleanupReceipt',{binding,cleanupOpId:job.cleanupOpId},this.rpc.budget?.rpc??650);
        if(r.status==='PRESENT'&&r.body?.success===true){
          this.store.retireClean(token,r.body);
          this.report.reason='LATE_CLEAN';
        }
      }catch(e){
        if(['STORAGE','STATE'].includes(e.category))throw e;
        this.report.reason=e.code??'MAINTENANCE_REQUIRED';
      }
    }
  }
  async reconcile(initialError) {
    const store = this.store;
    const {token, binding} = store.pendingAttempt();
    const live=this.rpc.live, budget=this.rpc.budget;
    const end = performance.now() + (budget?.recovery??3000);
    const call = (op, data, cap=Infinity) => {
      const ms = Math.min(cap,budget?.rpc??650, Math.floor(end-performance.now()));
      requireThat(ms > 0, 'RECONCILIATION_DEADLINE', 'PEER');
      return this.rpc.platform==='windows'?this.rpc(op,data,ms,end):this.rpc(op,data,ms);
    };
    let connected=false;
    if(this.rpc.platform==='windows')this.report.attempts=0;
    // Windows may still be in its bounded preparation after an ACK is lost.
    // Only a read may be repeated. Other current-only peers keep their policy.
    const terminal=e=>['AUTH','EVIDENCE'].includes(e?.category)||
      ['WINDOWS_ADAPTER_AUTH','WINDOWS_ADAPTER_BINDING','WINDOWS_GUEST_BINDING',
        'PACKAGE_ARTIFACT_DIGEST','PACKAGE_DIGEST','PACKAGE_HEADER','PACKAGE_RESULT_OFFER'].includes(e?.code);
    const tries=this.rpc.platform==='windows' ? (terminal(initialError)?0:24) : this.rpc.currentOnly ? 2 : (budget?.tries??3);
    for (let i=0; i<tries && performance.now()<end; i++) {
      await wait(Math.min(end-performance.now(),live?Math.min(1200,300+i*100):60 * 2**i));
      if(performance.now()>=end)break;
      this.report.attempts = i+1;
      try {
        const {job} = store.pendingAttempt();
        if (job.phase === 'CLOSED' || job.disputed) return;
        if(live && !connected){
          await this.rpc.reconnect(binding,end);
          connected=true;
          this.rpc.progress?.('CONNECTED','OK',i+1);
        }
        let proof;
        if (job.cleanupOpId) {
          // Once an intent exists even an ABSENT reply cannot authorize a second finalize.
          const reply = await call('queryCleanupReceipt', {binding, cleanupOpId:job.cleanupOpId});
          requireThat(reply.status === 'PRESENT', 'RECEIPT_ABSENT', 'PEER');
          proof = reply.body;
        } else {
          const execution = await call('queryExecution', {binding});
          if(this.rpc.platform==='windows' && execution.executionPhase)
            store.observeWindowsProgress(token,execution.executionPhase);
          requireThat(execution.status === 'FINISHED', 'EXECUTION_' + execution.status, 'PEER');
          const reply = await call('queryResult', {binding});
          if(this.rpc.platform==='windows' && reply.executionPhase)
            store.observeWindowsProgress(token,reply.executionPhase);
          requireThat(reply.status === 'PRESENT', 'RESULT_ABSENT', 'PEER');
          const saved = store.result(token,reply.body);
          if (saved.phase === 'CLOSED') return;
          // This is the first cleanup. The peer must recognize the original binding and both digests.
          const intent = store.recoverCleanup(token,reply.body);
          proof = await finalize(call,binding,intent,Math.min(end,performance.now()+(budget?.cleanup??3000)));
        }
        const done = store.receipt(token, proof);
        if (done.cleanup === 'CONFIRMED') store.recheckRecovered(done.jobId);
        this.report.reason = done.cleanup;
        this.rpc.progress?.('RECONCILED',done.cleanup,i+1);
        return;
      } catch (e) {
        if (e.category === 'STORAGE' || e.category === 'STATE' || e.code === 'STALE_GRANT') throw e;
        if(live && e.code!=='EXECUTION_IN_PROGRESS' && e.code!=='RECEIPT_ABSENT')connected=false;
        this.report.reason = e.code ?? 'PEER_UNAVAILABLE';
        this.rpc.progress?.('READBACK_FAILED',this.report.reason,i+1);
        const current = store.inspect().active;
        if (!current || current.phase === 'CLOSED') return;
        const detail=this.rpc.readDiagnostic?.(binding,e);
        if (current.phase !== 'RECONCILING') store.uncertain(token,detail);
        // REFUSED is not a transient absence. Supervisor UNRESOLVED means the
        // active task ended without a result. Only ambiguous UNKNOWN gets two
        // more readbacks, still within the original deadline and attempt cap.
        const refused=Boolean(detail)&&(terminal(e)||detail.status==='REFUSED');
        const unknown=this.rpc.currentOnly&&e.code==='EXECUTION_UNKNOWN';
        const stop=e.category==='EVIDENCE'||refused||
          (unknown&&(!detail||detail.status==='UNRESOLVED'||i>=2));
        if(detail)store.windowsReadbackFailure(token,{...detail,attempt:i+1,
          remainingMs:Math.max(0,Math.floor(end-performance.now())),stop:Boolean(stop)});
        if(stop)break;
      }
    }
    store.exhaust(token);
    this.report.reason='RECONCILIATION_EXHAUSTED';
    this.rpc.progress?.('QUARANTINED',this.report.reason,this.report.attempts);
  }
}
