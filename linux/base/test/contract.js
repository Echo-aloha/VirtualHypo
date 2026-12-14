// Isolated VM contract checks. Deliberately uses synthetic Windows replies.
import assert from 'node:assert/strict';
import { NodeStore } from '../src/store.mjs';
import { clean, Guest } from '../src/guest.mjs';
import { reconcileCleanup } from '../src/controller.mjs';
import { hash, spec, verifySnapshot } from '../src/request.mjs';

const windows = new NodeStore('windows', ':memory:');
const linux = new NodeStore('linux', ':memory:');
try {
  const request = spec({platform: 'windows', entrypoint: 'app.ps1', idempotencyKey: 'job-1'});
  const files = [{path: 'app.ps1', sha256: hash(''), content: ''}];
  const {id} = windows.submit(request, files);
  assert.equal(windows.submit(request, files).id, id);
  assert.throws(() => windows.submit({...request, arguments: ['changed']}, files), /IDEMPOTENCY_CONFLICT/);
  const first = windows.claim();
  assert.equal(first.id, id);
  assert.equal(windows.claim(), undefined);
  assert.equal(windows.recoverUnsent(id), true);
  const second = windows.claim();
  assert.equal(second.id, id);
  const binding = {vmId: 'fixture', bootId: 'boot-1', leaseId: 'lease-1', configGeneration: 2};
  assert.throws(() => windows.beginRun(id, first.owner, binding), /STALE_CLAIM/);
  windows.beginRun(id, second.owner, binding);
  assert.equal(windows.recoverUnsent(id), false);
  windows.commitResult(id, {status: 'failed', exitCode: 7, artifacts: [], missingArtifacts: []});
  windows.beginCleanup(id);
  assert.throws(() => windows.beginCleanup(id), /STALE_CLEANUP/);
  const reply = {accepted: true, cleanupReceipt: {jobId: id, cleanupSucceeded: true, workspaceRemoved: true,
    processTreeTerminated: true, hkcuClean: true, sharedDirsClean: true, profileDirClean: true}};
  const incomplete = structuredClone(reply);
  delete incomplete.cleanupReceipt.processTreeTerminated;
  assert.equal(clean('windows', id, incomplete), false);
  assert.throws(() => reconcileCleanup(windows, id, {...binding, bootId: 'boot-2'}, reply), /BINDING_MISMATCH/);
  assert.throws(() => reconcileCleanup(windows, id, binding, incomplete), /EVIDENCE_INCOMPLETE/);
  const next = windows.submit({...request, idempotencyKey: 'next'}, files);
  assert.equal(windows.claim(), undefined);
  const other = linux.submit(spec({platform: 'linux', entrypoint: 'app.py'}), [{...files[0], path: 'app.py'}]);
  assert.equal(linux.claim().id, other.id);
  reconcileCleanup(windows, id, binding, reply);
  assert.equal(windows.result(id).exitCode, 7);
  assert.equal(windows.result(id).cleanupSucceeded, true);
  assert.equal(windows.result(id).passed, false);
  assert.equal(windows.cancel(next.id).phase, 'CANCELLED_BEFORE_RUN');
  assert.equal(windows.cancel(next.id).cleanupSucceeded, null);
  const peer = new Guest({platform: 'windows'}, async frame => ({
    ...frame, accepted: true, status: 'completed', stdout: 'ok', stderr: '', exitCode: 0,
    artifacts: [{path: 'proof.txt', content: '', sha256: 'wrong'}]
  }));
  const held = await peer.run(binding, {id, spec: {...request, artifacts: ['proof.txt']}, files});
  assert.equal(held.holdReason, 'ARTIFACT_INTEGRITY');
  assert.equal(held.exitCode, 0);
  assert.deepEqual(held.artifacts, []);
  const sent = [];
  let active = null;
  const timedPeer = new Guest({platform: 'linux'}, async frame => {
    sent.push(frame.frameType);
    return {accepted: true, jobId: active};
  });
  const signal = new AbortController().signal;
  assert.equal(await timedPeer.cancel(binding, id, signal), false);
  active = id;
  assert.equal(await timedPeer.cancel(binding, id, signal), true);
  assert.deepEqual(sent, ['query','query','cancel']);
  assert.throws(() => verifySnapshot([{...files[0], content: 'AA=='}], 'app.ps1'), /INTEGRITY/);
  assert.throws(() => verifySnapshot([...files, {...files[0], path: 'APP.PS1'}], 'app.ps1'), /COLLISION/);
  assert.throws(() => spec({platform: 'linux', entrypoint: '../app.py'}), /PATH/);
  assert.throws(() => spec({platform: 'windows', entrypoint: 'app.ps1', network: 'online'}), /UNKNOWN_SUBMIT_FIELD/);
  console.log('Contract checks completed with synthetic replies.');
} finally {
  windows.db.close();
  linux.db.close();
}
