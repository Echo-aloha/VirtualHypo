import { hash, relative, spec, verifySnapshot } from './request.mjs';

export class TaskError extends Error {
  constructor(code, category = 'VALIDATION', cause) {
    super(code, {cause});
    this.code = code;
    this.category = category;
  }
}
export function requireThat(ok, code, category) {
  if (!ok) throw new TaskError(code, category);
}
export const uuid = s => typeof s === 'string' &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
export const positive = n => Number.isSafeInteger(n) && n > 0;
const string = s => typeof s === 'string' && s.isWellFormed() && !s.includes('\0');
const compare = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const MiB = 1024 * 1024;

export function shape(value, keys, optional = []) {
  requireThat(value && Object.getPrototypeOf(value) === Object.prototype &&
    keys.every(k => Object.hasOwn(value, k)) &&
    Object.keys(value).every(k => keys.includes(k) || optional.includes(k)), 'INVALID_FIELDS');
}

// Only for validated protocol objects with ASCII field names and integer numbers.
export function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k =>
    JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
export const digest = v => hash(canonical(v));

export function validateDeployment(d) {
  shape(d, ['nodeId', 'platform', 'vmId', 'configGeneration', 'resourcePolicyVersion']);
  requireThat(['linux', 'windows'].includes(d.platform) && uuid(d.nodeId) && uuid(d.vmId) &&
    positive(d.configGeneration) && positive(d.resourcePolicyVersion), 'INVALID_DEPLOYMENT');
}
export function validateOwner(owner) {
  shape(owner, ['controllerInstanceId', 'controllerEpoch']);
  requireThat(uuid(owner.controllerInstanceId) && positive(owner.controllerEpoch), 'INVALID_OWNER');
}
function pathName(s) {
  requireThat(string(s), 'INVALID_PATH');
  return relative(s.normalize('NFC'));
}
export function normalizeTask(deployment, input, files) {
  validateDeployment(deployment);
  shape(input, ['platform', 'entrypoint'], ['arguments', 'artifacts', 'timeoutSeconds', 'idempotencyKey']);
  requireThat(input.idempotencyKey != null, 'IDEMPOTENCY_KEY_REQUIRED');
  requireThat(input.platform === deployment.platform, 'NODE_MISMATCH');
  requireThat(Array.isArray(files) && files.length <= 4000, 'SNAPSHOT_LIMIT');
  try {
    const {idempotencyKey, ...task} = spec(input);
    task.entrypoint = pathName(task.entrypoint);
    requireThat(task.entrypoint.endsWith('.py'), 'OFFLINE_PYTHON_ONLY');
    task.arguments = Array.from(task.arguments);
    requireThat(task.arguments.every(a => string(a) && Buffer.byteLength(a) <= 4096), 'ARGUMENT_LIMIT');
    task.artifacts = Array.from(task.artifacts, pathName).sort(compare);
    spec(task); // Repeat on normalized paths, including excluded names and aliases.
    const snapshot = Array.from(files, f => {
      shape(f, ['path', 'size', 'content', 'sha256']);
      return {...f, path: pathName(f.path)};
    }).sort((a, b) => compare(a.path, b.path));
    verifySnapshot(snapshot, task.entrypoint);
    for (const f of snapshot) requireThat(Buffer.byteLength(f.content, 'base64') === f.size, 'SIZE_MISMATCH');
    requireThat(Buffer.byteLength(JSON.stringify([task, snapshot])) <= 48 * MiB, 'FRAME_LIMIT');
    const request = {...task, version: 1, network: 'offline', profile: task.platform + '-python-offline',
      resourcePolicyVersion: deployment.resourcePolicyVersion, configGeneration: deployment.configGeneration,
      files: snapshot.map(({path, size, sha256}) => ({path, size, sha256}))};
    return {request, snapshot, idempotencyKey, requestDigest: digest(request)};
  } catch (e) {
    if (e instanceof TaskError) throw e;
    throw new TaskError(/^[A-Z_]+$/.test(e.message) ? e.message : 'INVALID_TASK', 'VALIDATION', e);
  }
}

function output(o) {
  shape(o, ['text', 'totalBytes', 'truncated']);
  requireThat(typeof o.text === 'string' && o.text.isWellFormed() && Number.isSafeInteger(o.totalBytes),
    'INVALID_OUTPUT');
  const n = Buffer.byteLength(o.text);
  requireThat(n <= 3 * MiB && o.totalBytes >= n && o.truncated === (o.totalBytes > n), 'INVALID_OUTPUT');
}

export function checkResult(result, declared,external=false) {
  shape(result, ['targetBinding', 'execution', 'exitCode', 'reason', 'stdout', 'stderr', 'files'],['stages']);
  if(Object.hasOwn(result,'stages')){
    const {compile,run}=result.stages;
    shape(result.stages,['compile','run']);
    for(const stage of [compile,run]){
      shape(stage,['state','exitCode','elapsedMs']);
      requireThat(Number.isSafeInteger(stage.elapsedMs)&&stage.elapsedMs>=0&&
        ((stage.state==='NOT_RUN'&&stage.elapsedMs===0&&stage.exitCode===null)||
         (['TIMED_OUT','CANCELLED'].includes(stage.state)&&stage.state===result.execution&&stage.exitCode===null)||
         (Number.isInteger(stage.exitCode)&&stage.state===(stage.exitCode===0?'SUCCEEDED':'FAILED'))),'STAGE');
    }
    const last=run.state==='NOT_RUN'?compile:run;
    requireThat(last.state===result.execution&&last.exitCode===result.exitCode&&
      (['SUCCEEDED','NOT_RUN'].includes(compile.state)||run.state==='NOT_RUN'),'STAGE_ORDER');
  }
  const {execution, exitCode, reason, files} = result;
  requireThat(string(reason) && reason.length > 0 && reason.length <= 256 &&
    (exitCode === null || (Number.isInteger(exitCode) && exitCode >= -2147483648 && exitCode <= 4294967295)) &&
    (execution === 'SUCCEEDED' ? exitCode === 0 : execution === 'FAILED' ? exitCode !== 0 :
      ['CANCELLED', 'TIMED_OUT'].includes(execution)), 'INVALID_OUTCOME');
  output(result.stdout);
  output(result.stderr);
  requireThat(Array.isArray(files) && files.length === declared.length, 'INCOMPLETE_MANIFEST');
  const seen = new Set();
  let remaining = external?4*MiB:MiB;
  const manifest = files.map(f => {
    shape(f, ['path'], ['missing', 'size', 'sha256', external?'external':'content']);
    requireThat(declared.includes(f.path) && !seen.has(f.path), 'ARTIFACT_PATH');
    seen.add(f.path);
    if (f.missing === true) {
      shape(f, ['path', 'missing']);
      return {path: f.path, status: 'MISSING'};
    }
    if(external){
      shape(f,['path','size','sha256','external']);
      requireThat(f.external===true&&Number.isSafeInteger(f.size)&&f.size>=0&&f.size<=remaining&&
        typeof f.sha256==='string'&&/^[a-f0-9]{64}$/.test(f.sha256),'INVALID_ARTIFACT');
      remaining-=f.size;
      return {path:f.path,size:f.size,sha256:f.sha256,status:'VERIFIED'};
    }
    shape(f, ['path', 'size', 'sha256', 'content']);
    requireThat(Number.isSafeInteger(f.size) && f.size >= 0 && typeof f.content === 'string' &&
      f.content.length <= 4 * Math.ceil(remaining / 3) && typeof f.sha256 === 'string' &&
      /^[0-9a-f]{64}$/.test(f.sha256), 'INVALID_ARTIFACT');
    const bytes = Buffer.from(f.content, 'base64');
    remaining -= bytes.length;
    requireThat(remaining >= 0 && bytes.toString('base64') === f.content, 'ARTIFACT_LIMIT');
    const actual = hash(bytes);
    return {path: f.path, size: bytes.length, sha256: actual,
      status: actual === f.sha256 && bytes.length === f.size ? 'VERIFIED' : 'INVALID'};
  }).sort((a, b) => compare(a.path, b.path));
  const artifacts = ['INVALID', 'MISSING'].find(s => manifest.some(m => m.status === s)) ?? 'VERIFIED';
  return {artifacts, manifest, manifestDigest: digest(manifest), resultDigest: digest(result)};
}

export function checkReceipt(r, intent) {
  return receiptShape(r, intent, 'SYNTHETIC_PEER');
}

// Only after authenticated readback by the private Linux transport.
export function checkLinuxReceipt(r, intent, binding) {
  requireThat(digest(r.targetBinding) === digest(binding), 'RECEIPT_BINDING');
  return receiptShape(r, intent, 'LINUX_CGROUP_V2');
}

export function checkWindowsReceipt(r, intent, binding) {
  requireThat(binding.platform === 'windows' && digest(r.targetBinding) === digest(binding), 'RECEIPT_BINDING');
  return receiptShape(r, intent, 'WINDOWS_JOB_OBJECT');
}

export function workspaceCleanupConfirmed(receipt) {
  if (receipt?.receiptVersion===2)
    return receipt.source==='WINDOWS_JOB_OBJECT' && receipt.workspaceRemoved===false &&
      receipt.taskContentsCleared===true && receipt.workVolumeRetained===true;
  return receipt?.receiptVersion===1 && receipt.workspaceRemoved===true;
}

function receiptShape(r, intent, source) {
  const retained=r.receiptVersion===2 && source==='WINDOWS_JOB_OBJECT';
  shape(r, ['receiptVersion', 'receiptId', 'cleanupOpId', 'targetBinding', 'manifestDigest',
    'resultDigest', 'startedAt', 'endedAt', 'supervisorId', 'processesZero', 'workspaceRemoved',
    'protectedRootVerified', 'success', 'error', 'source', ...(retained?['taskContentsCleared','workVolumeRetained']:[])]);
  const facts = [r.processesZero,r.workspaceRemoved,r.protectedRootVerified,
    ...(retained?[r.taskContentsCleared,r.workVolumeRetained]:[])];
  requireThat((r.receiptVersion===1 || retained) && uuid(r.receiptId) && r.cleanupOpId === intent.cleanupOpId &&
    r.manifestDigest === intent.manifestDigest && r.resultDigest === intent.resultDigest &&
    r.supervisorId === intent.attemptId && r.source === source &&
    positive(r.startedAt) && r.startedAt >= intent.createdAt && positive(r.endedAt) && r.endedAt >= r.startedAt &&
    facts.every(v => typeof v === 'boolean') && typeof r.success === 'boolean' &&
    (r.success ? r.processesZero && r.protectedRootVerified && workspaceCleanupConfirmed(r) && r.error === null :
      string(r.error) && r.error.length > 0 && r.error.length <= 256), 'INVALID_RECEIPT');
}

export function decide(job) {
  if (job.cleanup === 'FAILED' || job.artifacts === 'INVALID') return 'FAILED';
  requireThat(job.cleanup === 'CONFIRMED', 'CLEANUP_REQUIRED', 'STATE');
  if (job.artifacts === 'MISSING' || job.execution === 'FAILED') return 'FAILED';
  if (['TIMED_OUT', 'CANCELLED'].includes(job.execution)) return job.execution;
  requireThat(job.execution === 'SUCCEEDED' && job.exitCode === 0 && job.artifacts === 'VERIFIED',
    'INCOMPLETE_EVIDENCE', 'STATE');
  return 'PASSED';
}
