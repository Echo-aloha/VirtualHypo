import { hash } from './request.mjs';

const MiB = 1024 * 1024;
const zero = '00000000-0000-0000-0000-000000000000';

function accepted(reply) {
  if (reply?.accepted !== true) {
    const error = new Error(String(reply?.error ?? 'Guest refused frame').slice(0, 2048));
    error.code = String(reply?.reasonCode ?? 'GUEST_REFUSED').slice(0, 128);
    throw error;
  }
  return reply;
}

// exchange is supplied by the trusted node worker, never by CLI/MCP job arguments.
export class Guest {
  constructor(target, exchange) {
    this.target = target;
    this.exchange = exchange;
  }

  frame(type, binding, id, fields = {}) {
    const common = {frameType: type, ...binding, jobId: id, sentAt: new Date().toISOString()};
    return this.target.platform === 'linux'
      ? {...common, protocolVersion: 2, payload: fields}
      : {...common, protocolVersion: '2.0', type, ...fields};
  }

  async open(leaseId) {
    const {vmId, configGeneration, platform, runnerSid} = this.target;
    const binding = {vmId, configGeneration, bootId: 'discover', leaseId};
    const reply = accepted(await this.exchange(this.frame('hello', binding, zero), 10));
    const net = platform === 'linux' ? reply.networkState : reply.networkPreflight;
    if (reply.vmId !== vmId || reply.configGeneration !== configGeneration ||
        typeof reply.bootId !== 'string' || !reply.bootId.length || reply.bootId.length > 128 ||
        reply.quarantined !== false || reply.healthCheck?.passed !== true ||
        net?.networkIsolated !== true || net.networkAdapters !== 1 ||
        net.connectedNetworkAdapters !== 0 || net.hasDefaultRoute !== false) throw new Error('NODE_PREFLIGHT_FAILED');
    if (platform === 'windows' && (reply.nodeState !== 'READY' || reply.runnerAccount?.isAdmin !== false ||
        !runnerSid || reply.runnerAccount.sid !== runnerSid)) throw new Error('RUNNER_NOT_VERIFIED');
    return {...binding, bootId: reply.bootId};
  }

  async run(binding, job) {
    const {entrypoint, arguments: args, timeoutSeconds, artifacts} = job.spec;
    const linux = this.target.platform === 'linux';
    const fields = {entrypoint, arguments: args, timeoutSeconds, artifacts, files: job.files,
      ...(linux ? {useDefaultEntry: true, asyncExec: false} : {requiresGuiDesktop: false})};
    const reply = accepted(await this.exchange(this.frame('run', binding, job.id, fields), timeoutSeconds + 35));
    const r = linux ? reply.result : reply;
    if ((linux ? r?.id : r?.jobId) !== job.id || (!linux && (r.leaseId !== binding.leaseId ||
        r.vmId !== binding.vmId || r.bootId !== binding.bootId || r.configGeneration !== binding.configGeneration))) {
      throw new Error('RESULT_BINDING_MISMATCH');
    }
    if (!['completed','failed','timed_out','cancelled'].includes(r.status) || !Number.isSafeInteger(r.exitCode) ||
        (r.status === 'completed' && r.exitCode !== 0) || (r.status === 'failed' && r.exitCode === 0) ||
        typeof r.stdout !== 'string' || typeof r.stderr !== 'string' ||
        Buffer.byteLength(r.stdout) > 3 * MiB || Buffer.byteLength(r.stderr) > 3 * MiB ||
        !Array.isArray(r.artifacts)) throw new Error('INVALID_RESULT');
    let holdReason = null;
    if (linux && (!Array.isArray(r.survivingTaskPids) || r.survivingTaskPids.length)) holdReason = 'PROCESS_CLEANUP_UNCONFIRMED';

    const wanted = new Set(artifacts);
    const verified = [];
    let total = 0;
    for (const a of r.artifacts) {
      if (!a || !wanted.has(a.path) || typeof a.content !== 'string' || a.error ||
          a.content.length > 4 * Math.ceil((MiB - total) / 3)) { holdReason ??= 'INVALID_ARTIFACT'; break; }
      const bytes = Buffer.from(a.content, 'base64');
      total += bytes.length;
      if (total > MiB || bytes.toString('base64') !== a.content || hash(bytes) !== a.sha256) { holdReason ??= 'ARTIFACT_INTEGRITY'; break; }
      wanted.delete(a.path);
      verified.push({path: a.path, sha256: a.sha256, size: bytes.length, content: a.content});
    }
    // A missing requested artifact is explicit. Nothing is ever extracted into host source.
    return {status: r.status, exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr,
      stdoutTruncated: r.stdoutTruncated ?? null, stderrTruncated: r.stderrTruncated ?? null,
      artifacts: verified, missingArtifacts: [...wanted], holdReason, reasonCode: r.reasonCode ?? null};
  }

  async cancel(binding, id, signal) {
    if (this.target.platform === 'linux') {
      // Linux V2 can accept cancel before run arrives. Wait until this exact job is visible.
      const observed = accepted(await this.exchange(this.frame('query', binding, id, {jobId: id}), 10));
      if (observed.jobId == null || signal.aborted) return false;
      if (observed.jobId !== id) throw new Error('CANCEL_BINDING_MISMATCH');
      if (observed.result || observed.terminalCommitted === true) return true;
    }
    const r = await this.exchange(this.frame('cancel', binding, id), 10);
    // Windows uses this rejection for both not-yet-active and already-finished jobs.
    // Keep the request pending until an accepted cancel or the original terminal reply.
    if (r?.reasonCode === 'LATE_CANCEL_REJECTED') return false;
    if (r?.reasonCode !== 'LATE_CANCEL_IGNORED') accepted(r);
    return true;
  }

  async cleanup(binding, id) {
    if (this.target.platform === 'linux') {
      accepted(await this.exchange(this.frame('finalize', binding, id), 15));
      return this.exchange(this.frame('artifactAck', binding, id, {artifactAck: true}), 30);
    }
    return this.exchange(this.frame('finalize', binding, id, {artifactAck: true}), 30);
  }
}

export function clean(platform, id, reply) {
  const r = reply?.cleanupReceipt;
  if (reply?.accepted !== true || r?.jobId !== id || r.cleanupSucceeded !== true || r.workspaceRemoved !== true) return false;
  if (platform === 'linux') return Array.isArray(r.survivingTaskPids) && r.survivingTaskPids.length === 0 && r.persistentRootsIntact === true;
  return r.processTreeTerminated === true && r.hkcuClean === true && r.sharedDirsClean === true && r.profileDirClean === true;
}
