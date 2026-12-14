import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { clean } from './guest.mjs';

// Only a worker with an admitted, bounded guest transport calls this entry point.
export async function executeNext(store, guest) {
  if (store.platform !== guest.target.platform) throw new Error('NODE_MISMATCH');
  const job = store.claim();
  if (!job) return null;
  try {
    const binding = await guest.open('lease-' + randomUUID());
    if (!store.beginRun(job.id, job.owner, binding)) return store.result(job.id);
    const stop = new AbortController();
    const run = guest.run(binding, job);
    const watch = async () => {
      while (!stop.signal.aborted) {
        try { await delay(100, undefined, {signal: stop.signal}); }
        catch (e) { if (e.name === 'AbortError') return; throw e; }
        if (store.cancelRequested(job.id) && await guest.cancel(binding, job.id, stop.signal)) return;
      }
    };
    // The run reply is authoritative even when a cancel reply races its terminal commit.
    const cancelMonitor = watch().catch(error => store.fault(job.id, job.owner, error));
    let result;
    try {
      result = await run;
      store.commitResult(job.id, result);
    }
    finally { stop.abort(); await cancelMonitor; }
    if (!result.holdReason) await finalizeStored(store, guest, job.id);
  } catch (error) { store.fault(job.id, job.owner, error); }
  return store.result(job.id);
}

// A restart may resume a committed result before its first cleanup intent. If CLEANING is
// already durable, only an independently obtained bound receipt may resolve the uncertainty.
export async function finalizeStored(store, guest, id) {
  if (store.platform !== guest.target.platform) throw new Error('NODE_MISMATCH');
  const binding = store.binding(id);
  if (!binding || binding.vmId !== guest.target.vmId || binding.configGeneration !== guest.target.configGeneration) {
    throw new Error('RECOVERY_BINDING_MISMATCH');
  }
  store.beginCleanup(id);
  const reply = await guest.cleanup(binding, id);
  store.finish(id, reply?.cleanupReceipt ?? {reasonCode: reply?.reasonCode ?? 'MISSING_RECEIPT',
    error: String(reply?.error ?? '').slice(0, 2048)}, clean(store.platform, id, reply));
}

// Trusted readback from the admitted connection. No cleanup command is sent on this path.
export function reconcileCleanup(store, id, binding, reply) {
  const saved = store.binding(id);
  if (!saved || !['vmId','bootId','leaseId','configGeneration'].every(k => binding?.[k] === saved[k])) {
    throw new Error('RECOVERY_BINDING_MISMATCH');
  }
  if (!clean(store.platform, id, reply)) throw new Error('RECOVERY_EVIDENCE_INCOMPLETE');
  store.confirmRecovered(id, reply.cleanupReceipt);
}
