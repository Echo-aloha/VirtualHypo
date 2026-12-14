// Synthetic, independent process. Never executes the snapshot or a caller-selected command.
import net from 'node:net';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existing, paths, association } from '../src/fixture-authority.mjs';
import { checkResult, digest, requireThat, uuid, normalizeTask } from '../src/task-model.mjs';
import { address, checked } from './b2-fixture.mjs';
import { result, receipt } from './b1-fixture.mjs';
import { serveFixture } from './fixture-pipe.mjs';

const [raw, fault] = process.argv.slice(2);
const c = checked(JSON.parse(raw));
const files = paths(c);
const db = existing(files.peer);
const guard = existing(files.anchor);
const gate = existing(files.gate, 0);
const identity = db.prepare('SELECT * FROM identity').get();
requireThat(identity.deployment === association(c), 'PEER_IDENTITY');
const agentInstanceId = randomUUID();
const bootId = identity.boot;
db.exec('PRAGMA max_page_count=2048');
const attempt = id => db.prepare('SELECT * FROM attempts WHERE id=?').get(id);
const change = (fields, id, ...args) => db.prepare('UPDATE attempts SET ' + fields + ' WHERE id=?').run(...args, id);
function onceOnly(name) {
  return fault === name && db.prepare('INSERT OR IGNORE INTO faults VALUES(?)').run(name).changes === 1;
}
function authorize(msg) {
  const row = guard.prepare('SELECT * FROM authority WHERE k=1').get();
  requireThat(msg.deployment === identity.deployment && row.instance === msg.owner.controllerInstanceId &&
    row.epoch === msg.owner.controllerEpoch && row.proof === digest(msg.ticket), 'STALE_GRANT');
  // An abandoned grant alone is insufficient. The node gate must still be exclusively held.
  try { gate.exec('BEGIN EXCLUSIVE; ROLLBACK'); }
  catch (e) { if (e.errcode === 5) return; throw e; }
  throw Error('NO_LIVE_OWNER');
}
// Durable deadlines let the peer finish independently while the Controller is
// offline. On peer restart, resume monitoring the original rows only.
function settle(a, cancel = false) {
  const now = Date.now();
  if (a.result || (!cancel && now < Math.min(a.timeout,a.due))) return;
  const timed = now >= a.timeout && a.timeout <= a.due;
  const natural = now >= a.due || fault === 'natural';
  const patch = timed ? {execution:'TIMED_OUT',exitCode:null,reason:'DEADLINE'} :
    natural ? {} : {execution:'CANCELLED',exitCode:null,reason:'CANCEL'};
  if (fault === 'failed') Object.assign(patch,{execution:'FAILED',exitCode:7});
  change('result=?', a.id, JSON.stringify(result(JSON.parse(a.binding),patch)));
}
const monitor = setInterval(() => {
  for (const a of db.prepare('SELECT * FROM attempts WHERE result IS NULL').all()) settle(a);
}, 50);
function handle({op, params, owner}) {
  const now = Date.now();
  const generation = db.prepare('SELECT epoch,instance FROM identity').get();
  const {controllerInstanceId,controllerEpoch} = owner;
  if (op === 'hello') {
    requireThat(controllerEpoch > generation.epoch ||
      (generation.epoch === controllerEpoch && generation.instance === controllerInstanceId), 'OLD_EPOCH');
    db.prepare('UPDATE identity SET epoch=?,instance=?').run(controllerEpoch,controllerInstanceId);
    return {agentInstanceId, bootId};
  }
  requireThat(generation.epoch === controllerEpoch && generation.instance === controllerInstanceId, 'OLD_EPOCH');
  const b = params.binding;
  requireThat(uuid(b?.attemptId) && uuid(b.jobId) && uuid(b.leaseId) &&
    Object.entries(c.deployment).every(([k,v]) => b[k] === v), 'WRONG_TARGET');
  const id = b.attemptId;
  let a = attempt(id);
  if (a) requireThat(digest(JSON.parse(a.binding)) === digest(b), 'WRONG_BINDING');
  if (op === 'run') {
    requireThat(b.controllerEpoch === controllerEpoch && b.controllerInstanceId === controllerInstanceId &&
      b.agentInstanceId === agentInstanceId && b.bootId === bootId, 'OLD_ATTEMPT');
    if (a) {
      change('runs=runs+1', id);
      return {status: 'DUPLICATE'};
    }
    const {request:r, snapshot} = params.input;
    const fixed = normalizeTask(c.deployment, {platform: r.platform, entrypoint:r.entrypoint,
      arguments:r.arguments, timeoutSeconds:r.timeoutSeconds, artifacts:r.artifacts, idempotencyKey:'peer'}, snapshot);
    requireThat(fixed.requestDigest === b.requestDigest && digest(r) === b.requestDigest &&
      r.entrypoint === 'main.py' && r.artifacts.join(',') === 'out.txt', 'BAD_INPUT');
    const delay = ['slow','cancelLost','natural','timeout'].includes(fault) ? 1700 : 140;
    db.prepare('INSERT INTO attempts VALUES(?,?,?,?,?,NULL,NULL,NULL,1,1,0,0,0)')
      .run(id, JSON.stringify(b), now, now+delay, now+r.timeoutSeconds*1000);
    if (onceOnly('runLost')) return;
    return {status:'ACCEPTED'};
  }
  if (!a || fault === 'absent') return {status:'ABSENT'};
  if (fault === 'silent') return;
  if (op === 'cancel') requireThat(uuid(params.cancelOpId) && b.controllerEpoch === controllerEpoch,'BAD_CANCEL');
  settle(a, op === 'cancel');
  a = attempt(id);
  if (op === 'cancel') {
    change('cancels=cancels+1', id);
    if (onceOnly('cancelLost')) return;
    return {status: JSON.parse(a.result).execution === 'CANCELLED' ? 'ACCEPTED' : 'ALREADY_TERMINAL'};
  }
  if (op === 'queryExecution') return {status:a.result ? 'FINISHED' : 'IN_PROGRESS'};
  if (op === 'queryResult') {
    change('queries=queries+1',id);
    if (!a.result) return {status:'IN_PROGRESS'};
    if (onceOnly('resultLost')) return;
    const body = JSON.parse(a.result);
    if (fault === 'wrongResult') body.targetBinding.bootId = randomUUID();
    return {status:'PRESENT',body};
  }
  if (op === 'queryCleanupReceipt') {
    if (!a.receipt) return {status:'ABSENT'};
    const body = JSON.parse(a.receipt);
    requireThat(body.cleanupOpId === params.cleanupOpId, 'BAD_OPERATION');
    if (fault === 'wrongReceipt') body.targetBinding.controllerEpoch++;
    return {status:'PRESENT',body};
  }
  requireThat(a.result && uuid(params.cleanupOpId), 'MISSING_EVIDENCE');
  const {manifestDigest,resultDigest} = checkResult(JSON.parse(a.result), ['out.txt']);
  requireThat(params.manifestDigest === manifestDigest && params.resultDigest === resultDigest,
    'WRONG_MANIFEST');
  if (op === 'ackArtifacts') {
    requireThat(!a.ack || a.ack === params.cleanupOpId, 'OP_CONFLICT');
    change('ack=?', id, params.cleanupOpId);
    return {status:'STORED'};
  }
  requireThat(op === 'finalize' && a.ack === params.cleanupOpId, 'BAD_OPERATION');
  if (!a.receipt) {
    const body = receipt(b,{...params,attemptId:id},fault === 'cleanupFailed' ?
      {processesZero:false,success:false,error:'BUSY'} : {});
    change('receipt=?,cleans=cleans+1', id, JSON.stringify(body));
    if (onceOnly('receiptLost')) return;
  }
  const body = JSON.parse(attempt(id).receipt);
  if (fault === 'wrongReceipt') body.targetBinding.controllerEpoch++;
  return {status:'PRESENT',body};
}

const core = {handle(bytes) {
  const msg = JSON.parse(bytes);
  const {requestId,deployment,owner,op} = msg;
  const reply = {requestId,deployment,owner,op};
  try {
    // Count even rejected or duplicate authenticated frames, outside the effect transaction.
    if (op === 'run') db.exec('UPDATE ingress SET runs=runs+1');
    guard.exec('BEGIN IMMEDIATE');
    authorize(msg);
    requireThat(uuid(requestId) && msg.deadline >= Date.now() && msg.deadline <= Date.now()+2000, 'DEADLINE');
    db.exec('BEGIN IMMEDIATE');
    const data = handle(msg);
    db.exec('COMMIT');
    return data === undefined ? undefined : {...reply,data};
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    return {...reply,error:e.code ?? e.message};
  } finally { if (guard.isTransaction) guard.exec('ROLLBACK'); }
}};
const sockets = new Set();
const server = net.createServer(socket => {
  sockets.add(socket);
  socket.once('close', () => sockets.delete(socket));
  void serveFixture(socket,'peer',core);
});
server.maxConnections=4;
server.listen(address(c));
await once(server,'listening');
console.log('READY');
process.stdin.once('end', () => {
  clearInterval(monitor);
  server.close();
  for (const socket of sockets) socket.destroy();
  for (const item of [db,guard,gate]) item.close();
});
process.stdin.resume();
