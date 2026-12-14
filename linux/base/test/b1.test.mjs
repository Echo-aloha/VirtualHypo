import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { randomUUID as id } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { normalizeTask } from '../src/task-model.mjs';
import { location } from '../src/task-schema.mjs';
import { alice, bob, maintainer, connect, file, initialize, observation, peer, receipt, request, restart,
  result, submit } from './b1-fixture.mjs';

const lab = fs.realpathSync(process.cwd());
assert.equal(path.basename(lab), 'B1-verify');
assert.equal(path.basename(path.dirname(lab)), 'test-output');
const worker = fileURLToPath(new URL('./b1-worker.mjs', import.meta.url));
const dirs = [], stores = [], children = new Set();
const create = () => {
  const root = fs.mkdtempSync(path.join(lab, 'run-'));
  dirs.push(root);
  return initialize(root);
};
const open = o => { const s = connect(o); stores.push(s); return s; };
const filename = o => location(o.root, o.deployment);
const rejects = (fn, code) => assert.throws(fn, {code});
function sql(o, fn) {
  const db = new DatabaseSync(filename(o));
  try { return fn(db); } finally { db.close(); }
}
function start(o = create()) {
  const s = open(o);
  const jobId = submit(s);
  s.observeFixture(observation);
  const c = s.claim();
  s.prepare(c);
  return {s, o, jobId, ...s.intent(c, peer())};
}

function model() {
  const o = create(), d = o.deployment;
  const norm = (patch = {}, files = [file()], dep = d) =>
    normalizeTask(dep, {...request(), ...patch}, files).requestDigest;
  const expected = 'be018920634ea42334ecff7a503cf047574e0f0b8c9b556273927c9d2d20e895';
  assert.equal(norm(), expected);
  assert.equal(norm({idempotencyKey: 'other'}), expected);
  const a = file('é'), b = file('e\u0301');
  assert.equal(norm({artifacts: ['z','é']}, [a,file()]), norm({artifacts: ['e\u0301','z']}, [file(),b]));
  assert.notEqual(norm({arguments: ['é']}), norm({arguments: ['e\u0301']}));
  for (const change of [{timeoutSeconds: 5}, {arguments: ['x']}, {artifacts: []}])
    assert.notEqual(norm(change), expected);
  assert.notEqual(norm({}, [file('main.py','other')]), expected);
  assert.notEqual(norm({}, [file()], {...d, resourcePolicyVersion: 2}), expected);
  for (const patch of [{submitterSid: 'S-1'}, {source: 'C:/'}, {profile: 'other'}, {workerClaimId: id()}])
    rejects(() => norm(patch), 'INVALID_FIELDS');
  rejects(() => norm({idempotencyKey: null}), 'IDEMPOTENCY_KEY_REQUIRED');
  rejects(() => norm({arguments: ['中'.repeat(1400)]}), 'ARGUMENT_LIMIT');
  rejects(() => norm({}, [a,b,file()]), 'PATH_COLLISION');
  rejects(() => norm({}, [file('../x'),file()]), 'INVALID_RELATIVE_PATH');
  rejects(() => norm({}, [{...file(), size: 1}]), 'SIZE_MISMATCH');
  rejects(() => norm({}, [{...file(), content: 'YQ=='}]), 'SNAPSHOT_INTEGRITY');
  const s = open(o);
  rejects(() => submit(s, 'k', 'linux', {sid: 'S-1-5-21-100-200-300-1001'}), 'AUTH_REQUIRED');
  console.log('T-B01 PASS fixed digest', expected);
}

function isolation() {
  const o = create(), w = initialize(o.root, 'windows');
  assert.notEqual(filename(o), filename(w));
  assert.throws(() => initialize(o.root), {code: 'EEXIST'});
  const a = open(o), b = open(w);
  submit(a);
  assert.deepEqual(b.inspect().queued, []);
  assert.equal(a.inspect().dispatchable, false);
  const checkpoint = a.inspect().checkpoint;
  a.close();
  rejects(() => connect({...o, dbId: w.dbId}), 'DB_IDENTITY');
  rejects(() => connect({...o, deployment: {...o.deployment, vmId: id()}}), 'DB_IDENTITY');
  rejects(() => connect({...o, checkpoint: null}), 'ROLLBACK_SUSPECTED');
  rejects(() => connect({...o, checkpoint: {...checkpoint, eventId: id()}}), 'ROLLBACK_SUSPECTED');
  const old = create(), before = fs.readFileSync(filename(old));
  const live = open(old);
  submit(live);
  const recent = live.inspect().checkpoint;
  live.close();
  fs.writeFileSync(filename(old), before);
  rejects(() => connect({...old, checkpoint: recent}), 'ROLLBACK_SUSPECTED');
  sql(o, db => db.exec('PRAGMA user_version=2'));
  rejects(() => connect(o), 'DB_SCHEMA');
  const broken = create();
  fs.writeFileSync(filename(broken), 'broken');
  rejects(() => connect(broken), 'DB_UNAVAILABLE');
  assert.equal(fs.readFileSync(filename(broken), 'utf8'), 'broken');
  fs.unlinkSync(filename(broken));
  rejects(() => connect(broken), 'DB_MISSING');
  assert.equal(fs.existsSync(filename(broken)), false);
  const gap = start();
  gap.s.close();
  sql(gap.o, db => db.exec('DELETE FROM active_slot'));
  rejects(() => connect(gap.o), 'DB_STATE');
  assert.ok(submit(b, 'k', 'windows'));
  console.log('T-B02 PASS separate files, missing/corrupt/version/identity/rollback denied');
}

const args = ['--disable-warning=ExperimentalWarning'];
async function race(mode, o) {
  const group = Array.from({length: 6}, () => {
    const child = fork(worker, [mode, JSON.stringify(o)], {execArgv: args, timeout: 20000});
    children.add(child);
    const closed = once(child, 'close');
    const first = once(child, 'message', {signal: AbortSignal.timeout(15000)});
    return {child, closed, first};
  });
  for (const item of await Promise.all(group.map(x => x.first))) assert.equal(item[0], 'ready');
  return Promise.all(group.map(async ({child, closed}) => {
    const reply = once(child, 'message', {signal: AbortSignal.timeout(15000)});
    child.send('go');
    const [{value}] = await reply;
    assert.equal((await closed)[0], 0);
    children.delete(child);
    return value;
  }));
}

async function contention() {
  const o = create(), w = initialize(o.root, 'windows');
  const ids = await race('submit', o);
  assert.equal(new Set(ids).size, 1);
  const s = open(o), other = open(w);
  const [job] = ids;
  assert.deepEqual(s.inspect().queued, [job]);
  assert.equal(submit(s), job);
  assert.equal(s.lookup(alice, 'k'), job);
  assert.equal(s.lookup(bob, 'k'), null);
  rejects(() => s.get(bob, job), 'NOT_FOUND');
  rejects(() => s.cancel(bob, job), 'NOT_FOUND');
  rejects(() => s.submit(alice, request(), [file('main.py','changed')]), 'IDEMPOTENCY_CONFLICT');
  assert.notEqual(submit(s, 'k', 'linux', bob), job);
  assert.notEqual(submit(other, 'k', 'windows'), job);
  assert.equal(open(o).lookup(alice, 'k'), job);
  console.log('T-B03 PASS submissions=6 distinct=1 SID and node isolated, lost reply recovered');
  assert.equal(s.claim(), null);
  s.observeFixture(observation);
  other.observeFixture(observation);
  const wins = (await race('claim', o)).filter(Boolean);
  assert.equal(wins.length, 1);
  const [c] = wins;
  assert.equal(c.jobId, job);
  assert.ok(other.claim());
  assert.equal(s.claim(), null);
  for (const patch of [{workerClaimId: id()}, {controllerEpoch: 2}, {attemptId: id()}, {controllerInstanceId: id()}])
    rejects(() => s.prepare({...c, ...patch}), 'STALE_CLAIM');
  s.prepare(c);
  assert.deepEqual(s.readInput(c).snapshot, [file()]);
  const next = restart(o, s.inspect().checkpoint);
  const current = open(next);
  rejects(() => current.claim(), 'STALE_OWNER');
  assert.equal(current.takeover(), 'REQUEUED');
  rejects(() => s.intent(c, peer()), 'STALE_OWNER');
  rejects(() => s.readInput(c), 'STALE_CLAIM');
  rejects(() => current.prepare(c), 'STALE_CLAIM');
  current.observeFixture(observation);
  const replacement = current.claim();
  assert.notEqual(replacement.workerClaimId, c.workerClaimId);
  assert.equal(replacement.jobId, c.jobId);
  rejects(() => current.prepare(c), 'STALE_CLAIM');
  assert.ok(other.inspect().slot);
  console.log('T-B04 PASS contenders=6 winners=1 otherNode=1 old owner/claim/attempt denied');
}

function lifecycle() {
  for (const [outcome, patch, expected, cleanupFailure = false] of [
    ['success', {}, 'PASSED'], ['nonzero', {execution: 'FAILED', exitCode: 7}, 'FAILED'],
    ['timeout', {execution: 'TIMED_OUT', exitCode: null}, 'TIMED_OUT'],
    ['cancel', {execution: 'CANCELLED', exitCode: null}, 'CANCELLED'],
    ['natural', {}, 'PASSED'], ['missing', {files: [{path: 'out.txt', missing: true}]}, 'FAILED'],
    ['cleanupFailure', {}, 'FAILED', true]
  ]) {
    const {s, token, binding, jobId} = start();
    rejects(() => s.cleanupIntent(token), 'ILLEGAL_TRANSITION');
    s.running(token);
    if (['cancel','natural'].includes(outcome)) {
      const j = s.cancel(alice, jobId);
      assert.equal(j.cancel, 'REQUESTED');
      assert.equal(s.cancelReply(token, j.cancelOpId, 'ACCEPTED').execution, 'RUNNING');
    }
    const saved = s.result(token, result(binding, patch));
    if (outcome === 'natural') assert.equal(saved.cancel, 'ALREADY_TERMINAL');
    if (outcome === 'missing') assert.equal(saved.artifacts, 'MISSING');
    const clean = s.cleanupIntent(token);
    const r = receipt(binding, clean, cleanupFailure ? {success: false, error: 'BUSY', processesZero: false} : {});
    const done = s.receipt(token, r);
    assert.equal(done.verdict, expected);
    assert.equal(done.exitCode, Object.hasOwn(patch,'exitCode') ? patch.exitCode : 0);
    assert.equal(s.get(alice, jobId).receipt.success, !cleanupFailure);
    assert.equal(!!s.inspect().slot, cleanupFailure);
    assert.equal(s.inspect().node.eligibility, cleanupFailure ? 'QUARANTINED' : 'CLOSED');
  }
  const bad = start();
  const failed = bad.s.result(bad.token, result(bad.binding, {files: [{...file('out.txt'), sha256: '0'.repeat(64)}]}));
  assert.equal(failed.artifacts, 'INVALID');
  assert.equal(failed.verdict, 'FAILED');
  rejects(() => bad.s.cleanupIntent(bad.token), 'ILLEGAL_TRANSITION');
  assert.ok(bad.s.inspect().slot);
  for (const step of [0,1,2]) {
    const s = open(create()), job = submit(s);
    s.observeFixture(observation);
    const c = step && s.claim();
    if (step === 2) s.prepare(c);
    const j = s.cancel(alice, job);
    assert.equal(j.cleanup, 'NOT_REQUIRED');
    assert.equal(j.exitCode, null);
    assert.equal(j.verdict, 'CANCELLED');
    assert.equal(s.inspect().slot, null);
    if (c) rejects(() => s.intent(c, peer()), 'STALE_CLAIM');
  }
  console.log('T-B05 PASS outcomes=7 invalid artifact held, before-send cancels=3');
}

function evidence() {
  const {o, s, jobId, token, binding} = start();
  const valid = result(binding);
  rejects(() => s.result({...token, attemptId: id()}, valid), 'STALE_CLAIM');
  for (const field of Object.keys(binding)) {
    const changed = typeof binding[field] === 'number' ? binding[field] + 1 : id();
    rejects(() => s.result(token, result({...binding, [field]: changed})), 'WRONG_BINDING');
  }
  assert.equal(s.inspect().active.phase, 'RECONCILING');
  assert.deepEqual(s.result(token, valid), s.result(token, valid));
  const clean = s.cleanupIntent(token);
  const r = receipt(binding, clean);
  for (const patch of [{cleanupOpId: id()}, {resultDigest: 'other'}, {manifestDigest: 'other'},
    {workspaceRemoved: false}, {protectedRootVerified: false}, {supervisorId: id()}, {processesZero: false}])
    rejects(() => s.receipt(token, {...r, ...patch}), 'INVALID_RECEIPT');
  rejects(() => s.receipt(token, {...r, targetBinding: {...binding, bootId: id()}}), 'WRONG_BINDING');
  assert.equal(s.inspect().active.cleanup, 'UNKNOWN');
  assert.equal(s.inspect().active.verdict, 'PENDING');
  const done = s.receipt(token, r);
  assert.equal(done.verdict, 'PASSED');
  assert.deepEqual(done, s.receipt(token, r));
  rejects(() => s.receipt(token, {...r, receiptId: id()}), 'EVIDENCE_CONFLICT');
  rejects(() => s.result(token, {...valid, reason: 'different'}), 'EVIDENCE_CONFLICT');
  rejects(() => s.recordMaintenance(alice, id(), id()), 'MAINTENANCE_DENIED');
  s.recordMaintenance(maintainer, id(), id());
  const {events, ...readback} = s.get(alice, jobId);
  assert.ok(events.some(event => event.code === 'EVIDENCE_CONFLICT'));
  assert.deepEqual(readback, {job: done, result: valid, receipt: r});
  assert.equal(s.inspect().node.eligibility, 'QUARANTINED');
  sql(o, db => {
    for (const table of ['verdicts','execution_attempts','state_events','maintenance_events','cleanup_receipts'])
      assert.throws(() => db.exec('DELETE FROM ' + table), /immutable evidence/);
    assert.throws(() => db.exec('UPDATE jobs SET facts=char(123,125)'), /immutable job/);
    assert.equal(db.prepare('SELECT count(*) n FROM verdicts').get().n, 1);
    assert.equal(db.prepare("SELECT count(*) n FROM state_events WHERE code='EVIDENCE_CONFLICT'").get().n, 2);
  });
  const x = start();
  x.s.uncertain(x.token);
  const final = x.s.exhaust(x.token);
  assert.equal(final.verdict, 'INDETERMINATE');
  assert.deepEqual(x.s.result(x.token, result(x.binding)), final);
  assert.ok(x.s.inspect().slot);
  const y = start();
  y.s.result(y.token, result(y.binding));
  rejects(() => y.s.result(y.token, result(y.binding, {reason: 'other'})), 'EVIDENCE_CONFLICT');
  rejects(() => y.s.cleanupIntent(y.token), 'ILLEGAL_TRANSITION');
  assert.ok(y.s.inspect().slot);
  const z = start();
  z.s.result(z.token, result(z.binding));
  const original = receipt(z.binding, z.s.cleanupIntent(z.token));
  const current = open(restart(z.o, z.s.inspect().checkpoint));
  assert.equal(current.takeover(), 'QUERY_ONLY');
  rejects(() => z.s.receipt(z.token, original), 'STALE_OWNER');
  rejects(() => current.receipt(z.token, {...original, targetBinding: {...z.binding, controllerEpoch: 2}}),
    'WRONG_BINDING');
  assert.equal(current.receipt(z.token, original).verdict, 'PASSED');
  assert.equal(current.inspect().slot, null);
  assert.equal(current.inspect().node.eligibility, 'QUARANTINED');
  const unavailable = open(create());
  unavailable.observeFixture({...observation, agentHealth: 'UNAVAILABLE'});
  assert.equal(unavailable.inspect().node.power, 'RUNNING');
  assert.equal(unavailable.inspect().node.eligibility, 'CLOSED');
  console.log('T-B06 PASS binding fields=' + Object.keys(binding).length + ' duplicates, conflicts, late proof, immutable verdict');
}

async function interrupt(o, cut) {
  const child = spawn(process.execPath, [...args, worker, 'crash', JSON.stringify(o), cut],
    {stdio: ['ignore','pipe','inherit'], timeout: 20000});
  children.add(child);
  const closed = once(child, 'close');
  let data = '';
  for await (const chunk of child.stdout) {
    data += chunk;
    if (data.includes('\n')) {
      assert.equal(data.trim(), 'BREAK ' + cut);
      assert.ok(child.kill('SIGKILL'));
      break;
    }
  }
  const [code, signal] = await closed;
  children.delete(child);
  assert.equal(data.trim(), 'BREAK ' + cut);
  assert.ok(signal === 'SIGKILL' || code !== 0);
}

async function crashes() {
  for (const [cut, phase, sends, expected] of [
    ['enqueue','QUEUED',0,'RECHECK'], ['claim','CLAIMED',0,'REQUEUED'],
    ['intent','RUN_INTENT',0,'QUERY_ONLY'], ['send','RUN_INTENT',1,'QUERY_ONLY'],
    ['result','RESULT_STORED',1,'QUERY_ONLY'], ['preCommit','CLEAN_INTENT',1,'QUERY_ONLY'],
    ['postCommit','CLOSED',1,'RECHECK']
  ]) {
    const o = create();
    const peerFile = path.join(o.root, 'peer.sqlite');
    const p = new DatabaseSync(peerFile);
    p.exec('CREATE TABLE sends(attemptId TEXT NOT NULL) STRICT');
    p.close();
    await interrupt(o, cut);
    const before = open(o);
    const job = before.lookup(alice, 'k');
    const proof = before.get(alice, job);
    assert.equal(proof.job.phase, phase);
    const committed = phase === 'CLOSED';
    assert.equal(!!proof.receipt, committed);
    assert.equal(!!proof.result, ['result','preCommit','postCommit'].includes(cut));
    assert.equal(proof.job.verdict, committed ? 'PASSED' : 'PENDING');
    const opts = restart(o, before.inspect().checkpoint);
    before.close();
    const after = open(opts);
    assert.equal(after.takeover(), expected);
    assert.equal(submit(after), job);
    assert.equal(after.claim(), null);
    const info = after.inspect();
    if (expected === 'QUERY_ONLY') {
      assert.equal(info.active.phase, 'RECONCILING');
      assert.equal(info.active.resumeFrom, phase);
      assert.equal(info.slot.attemptId, proof.job.attemptId);
      assert.equal(info.node.eligibility, 'QUARANTINED');
      if (cut === 'preCommit') assert.equal(info.active.cleanup, 'UNKNOWN');
      rejects(() => after.intent(info.slot, peer()), 'STALE_CLAIM');
    } else {
      assert.equal(info.slot, null);
      assert.deepEqual(info.queued, committed ? [] : [job]);
    }
    sql(o, db => {
      for (const t of ['cleanup_receipts','verdicts'])
        assert.equal(db.prepare('SELECT count(*) n FROM ' + t).get().n, Number(committed));
      assert.equal(db.prepare('SELECT count(*) n FROM execution_attempts').get().n,
        Number(!['claim','enqueue'].includes(cut)));
    });
    const read = new DatabaseSync(peerFile, {readOnly: true});
    const attempts = read.prepare('SELECT attemptId FROM sends').all().map(x => x.attemptId);
    read.close();
    assert.deepEqual(attempts, sends ? [proof.job.attemptId] : []);
    console.log('T-B07', cut, 'phase=' + phase, 'sends=' + attempts.length, expected, 'slot=' + !!info.slot);
  }
}

try {
  model();
  isolation();
  await contention();
  lifecycle();
  evidence();
  await crashes();
  console.log('T-B01..07 PASS');
} finally {
  for (const child of children) if (child.exitCode === null) child.kill();
  for (const s of stores) s.close();
  for (const root of dirs) {
    assert.equal(path.dirname(fs.realpathSync(root)), lab);
    assert.ok(path.basename(root).startsWith('run-'));
    fs.rmSync(root, {recursive: true, maxRetries: 3});
  }
}
