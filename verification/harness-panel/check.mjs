// Offline verification suite for VirtualHypo V3.0.5 Harness local gate & MCP Apps panel.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const rootDir = path.resolve(import.meta.dirname, '..', '..');

function findNodeModules(startDir) {
  let cur = path.resolve(startDir);
  while (true) {
    const candidate = path.join(cur, 'node_modules');
    if (fs.existsSync(path.join(candidate, '@modelcontextprotocol', 'sdk', 'package.json'))) {
      return candidate;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  const gitCommon = spawnSync('git', ['-C', startDir, 'rev-parse', '--git-common-dir'], { encoding: 'utf8' });
  if (gitCommon.status === 0) {
    const commonPath = path.resolve(startDir, gitCommon.stdout.trim());
    const candidate = path.resolve(commonPath, '..', 'node_modules');
    if (fs.existsSync(path.join(candidate, '@modelcontextprotocol', 'sdk', 'package.json'))) {
      return candidate;
    }
  }
  throw new Error('Unable to locate @modelcontextprotocol/sdk node_modules dynamically');
}
const sharedNodeModules = findNodeModules(path.join(rootDir, 'tools/build-panel'));
const {
  HARNESS_ID_RE,
  MAX_FILE_BYTES,
  MAX_SUBROOTS,
  MAX_SUBROOT_UTF8_BYTES,
  checkAdmission,
  checkSubroots,
  createInstanceTracker,
  isUiCapableClient,
  parseHarnessArg,
  readGateState,
  runCliGateCommand,
  updateGateState
} = await import(pathToFileURL(path.join(rootDir, 'client/base/src/harness-gate.mjs')).href);

const lab = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vh305-check-')));
const ownerRoot = path.join(lab, 'workspace');
const gateBase = path.join(lab, 'local-appdata', 'VirtualHypoV3-Harness');
const projA = path.join(ownerRoot, 'project-a');
const projB = path.join(ownerRoot, 'project-b');
const projASub = path.join(projA, 'nested');
const excludedDir = path.join(ownerRoot, 'private-zone');
for (const d of [projA, projB, projASub, excludedDir]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(projA, 'main.py'), 'print("a")');
fs.writeFileSync(path.join(projB, 'main.py'), 'print("b")');
fs.writeFileSync(path.join(projASub, 'main.py'), 'print("nested")');

let ownerState = {
  version: 1,
  enabled: true,
  root: ownerRoot,
  exclude: ['private-zone'],
  revision: randomBytes(16).toString('hex')
};
const readOwnerPolicy = () => (ownerState ? structuredClone(ownerState) : null);

console.log('1. Testing parseHarnessArg, missing config default closed, missing ID fail-closed...');
assert.equal(parseHarnessArg(['--harness', 'agy']), 'agy');
assert.equal(parseHarnessArg(['--harness=codex']), 'codex');
assert.equal(parseHarnessArg(['--harness', 'deepseek']), 'deepseek');
assert.equal(parseHarnessArg(['--harness', 'opencode']), 'opencode');
assert.equal(parseHarnessArg([]), null);
assert.throws(() => parseHarnessArg(['--enable-mcp-app']), { code: 'INVALID_HARNESS_FLAG' });
assert.throws(() => parseHarnessArg(['--harness', 'BAD!']), { code: 'INVALID_HARNESS_ID' });
assert.throws(() => parseHarnessArg(['--harness', 'agy', '--harness', 'codex']), { code: 'INVALID_HARNESS_ID' });

const missingIdState = readGateState({ harnessId: null, role: 'linux', formalDev: true, baseDir: gateBase, readOwnerPolicy });
assert.equal(missingIdState.enabled, false);
assert.equal(missingIdState.missingId, true);
assert.equal(missingIdState.blockCode, 'HARNESS_ID_REQUIRED');
assert.throws(() => checkAdmission(missingIdState), { code: 'HARNESS_ID_REQUIRED' });

const initialMissing = readGateState({ harnessId: 'agy', role: 'linux', formalDev: true, baseDir: gateBase, readOwnerPolicy });
assert.equal(initialMissing.persisted, false);
assert.equal(initialMissing.enabled, false);
assert.equal(initialMissing.revision, null);
assert.equal(initialMissing.blockCode, 'HARNESS_PAUSED');
assert.throws(() => checkAdmission(initialMissing), { code: 'HARNESS_PAUSED' });

console.log('2. Testing first-time enable, persistence, pause, and global OFF precedence...');
const enabledAgy = await updateGateState({
  harnessId: 'agy',
  role: 'linux',
  baseDir: gateBase,
  readOwnerPolicy,
  expectedRevision: null,
  mutate: cur => ({ ...cur, enabled: true, subrootsChanged: false })
});
assert.equal(enabledAgy.persisted, true);
assert.equal(enabledAgy.enabled, true);
assert.match(enabledAgy.revision, /^[0-9a-f]{32}$/);

const pausedAgy = await updateGateState({
  harnessId: 'agy',
  role: 'linux',
  baseDir: gateBase,
  readOwnerPolicy,
  allowUnconditionalPause: true,
  mutate: cur => ({ ...cur, enabled: false, subrootsChanged: false })
});
assert.equal(pausedAgy.enabled, false);

const rereadPaused = readGateState({ harnessId: 'agy', role: 'linux', formalDev: true, baseDir: gateBase, readOwnerPolicy });
assert.equal(rereadPaused.enabled, false);
assert.equal(rereadPaused.persisted, true);

// Re-enable and verify global OFF overrides local ON
const enabledAgain = await updateGateState({
  harnessId: 'agy',
  role: 'linux',
  baseDir: gateBase,
  readOwnerPolicy,
  expectedRevision: rereadPaused.revision,
  mutate: cur => ({ ...cur, enabled: true, subrootsChanged: false })
});
ownerState.enabled = false;
const underGlobalOff = readGateState({ harnessId: 'agy', role: 'linux', formalDev: true, baseDir: gateBase, readOwnerPolicy });
assert.throws(() => checkAdmission(underGlobalOff), /OWNER_DISABLED/);
ownerState.enabled = true;

console.log('3. Testing capacity limits (16x256B <= 8KiB) & multi-subroot whitelist...');
const sixteenNames = [];
for (let i = 0; i < MAX_SUBROOTS; i++) {
  const dirName = `p${String(i).padStart(2, '0')}_` + 'x'.repeat(120) + '/' + 'y'.repeat(131);
  assert.equal(Buffer.byteLength(dirName, 'utf8'), MAX_SUBROOT_UTF8_BYTES);
  fs.mkdirSync(path.join(ownerRoot, dirName), { recursive: true });
  sixteenNames.push(dirName);
}
const saved16 = await updateGateState({
  harnessId: 'codex',
  role: 'linux',
  baseDir: gateBase,
  readOwnerPolicy,
  expectedRevision: null,
  mutate: cur => ({ ...cur, enabled: true, subroots: sixteenNames, subrootsChanged: true })
});
assert.equal(saved16.subroots.length, 16);
const codexFileSize = fs.statSync(path.join(gateBase, 'codex', 'linux.json')).size;
assert(codexFileSize <= MAX_FILE_BYTES, `Expected <= ${MAX_FILE_BYTES}, got ${codexFileSize}`);

const dir17 = 'p16_extra';
fs.mkdirSync(path.join(ownerRoot, dir17), { recursive: true });
await assert.rejects(
  updateGateState({
    harnessId: 'codex',
    role: 'linux',
    baseDir: gateBase,
    readOwnerPolicy,
    expectedRevision: saved16.revision,
    mutate: cur => ({ ...cur, subroots: [...cur.subroots, dir17], subrootsChanged: true })
  }),
  /INVALID_SUBROOT/
);

const dir257 = 'z'.repeat(128) + '/' + 'z'.repeat(128);
assert.equal(Buffer.byteLength(dir257, 'utf8'), 257);
fs.mkdirSync(path.join(ownerRoot, dir257), { recursive: true });
await assert.rejects(
  updateGateState({
    harnessId: 'codex',
    role: 'linux',
    baseDir: gateBase,
    readOwnerPolicy,
    expectedRevision: saved16.revision,
    mutate: cur => ({ ...cur, subroots: [dir257], subrootsChanged: true })
  }),
  /INVALID_SUBROOT/
);

await assert.rejects(
  updateGateState({
    harnessId: 'codex',
    role: 'linux',
    baseDir: gateBase,
    readOwnerPolicy,
    expectedRevision: saved16.revision,
    mutate: cur => ({ ...cur, subroots: ['private-zone'], subrootsChanged: true })
  }),
  { code: 'OWNER_EXCLUDED' }
);

// Whitelist allow/deny + non-fallback on invalidated global root
const whitelistState = await updateGateState({
  harnessId: 'agy',
  role: 'linux',
  baseDir: gateBase,
  readOwnerPolicy,
  expectedRevision: enabledAgain.revision,
  mutate: cur => ({ ...cur, enabled: true, subroots: ['project-a'], subrootsChanged: true })
});
checkSubroots(projA, ownerState, whitelistState.subroots);
checkSubroots(projASub, ownerState, whitelistState.subroots);
assert.throws(() => checkSubroots(projB, ownerState, whitelistState.subroots), { code: 'HARNESS_OUTSIDE_SCOPE' });
const emptyRootAlt = path.join(lab, 'other-workspace');
fs.mkdirSync(emptyRootAlt);
assert.throws(
  () => checkSubroots(emptyRootAlt, { ...ownerState, root: emptyRootAlt }, whitelistState.subroots),
  { code: 'HARNESS_OUTSIDE_SCOPE' }
);

// Corrupted gate file fails closed
const badFile = path.join(gateBase, 'corrupt', 'linux.json');
fs.mkdirSync(path.dirname(badFile), { recursive: true });
fs.writeFileSync(badFile, '{broken');
const corruptRead = readGateState({ harnessId: 'corrupt', role: 'linux', formalDev: true, baseDir: gateBase, readOwnerPolicy });
assert.equal(corruptRead.enabled, false);
assert.equal(corruptRead.blockCode, 'HARNESS_GATE_UNAVAILABLE');
assert.throws(() => checkAdmission(corruptRead), { code: 'HARNESS_GATE_UNAVAILABLE' });

// Multi-invalid subroot removal: deleting s1/s2 on disk must still allow removing s1 individually while keeping s2, then removing s2
const s1 = path.join(ownerRoot, 'stale-one');
const s2 = path.join(ownerRoot, 'stale-two');
fs.mkdirSync(s1, { recursive: true });
fs.mkdirSync(s2, { recursive: true });
const staleInit = await updateGateState({
  harnessId: 'stale-test',
  role: 'linux',
  baseDir: gateBase,
  readOwnerPolicy,
  expectedRevision: null,
  mutate: cur => ({ ...cur, enabled: true, subroots: ['stale-one', 'stale-two'] })
});
fs.rmSync(s1, { recursive: true, force: true });
fs.rmSync(s2, { recursive: true, force: true });
const afterRm1 = await updateGateState({
  harnessId: 'stale-test',
  role: 'linux',
  baseDir: gateBase,
  readOwnerPolicy,
  expectedRevision: staleInit.revision,
  mutate: cur => ({ ...cur, subroots: cur.subroots.filter(x => x !== 'stale-one') })
});
assert.deepEqual(afterRm1.subroots, ['stale-two']);
const afterRm2 = await runCliGateCommand({
  argv: ['stale-test', 'linux', 'allow-remove', 'stale-two'],
  role: 'linux',
  baseDir: gateBase,
  readOwnerPolicy
});
assert.deepEqual(afterRm2.subroots, []);
await assert.rejects(
  runCliGateCommand({
    argv: ['stale-test', 'linux', 'allow-add', 'stale-three'],
    role: 'linux',
    baseDir: gateBase,
    readOwnerPolicy
  }),
  { code: 'HARNESS_SUBROOT_MISSING' }
);

console.log('4. Testing >128 unresolved ledger protection, 32-entry settled eviction & Windows session tracking...');
const tracker = createInstanceTracker('windows');
const tracked=[];
for (let i = 0; i < 40; i++) {
  const jobId = randomUUID();
  tracked.push(jobId);
  tracker.recordSubmit({ entrypoint: `f${i}.ps1` }, { jobId, phase: 'QUEUED' });
  if (i < 35) {
    tracker.updateJob(jobId, { phase: 'CLOSED', verdict: 'PASSED', cleanup: 'CONFIRMED' });
    tracker.markDelivery(jobId, 'RELEASED');
  } else if (i === 35) {
    // running
  } else if (i === 36) {
    tracker.updateJob(jobId, { phase: 'CLOSED', verdict: 'PASSED', cleanup: 'CONFIRMED' }); // delivery pending
  } else if (i === 37) {
    tracker.updateJob(jobId, { phase: 'CLOSED', verdict: 'INDETERMINATE', cleanup: 'UNKNOWN' }); // unknown cleanup
  } else if (i === 38) {
    tracker.updateJob(jobId, { phase: 'CLOSED', verdict: 'PASSED', cleanup: 'FAILED' });
  } else {
    tracker.updateJob(jobId, { phase: 'AWAIT_RESULT' });
  }
}
assert.equal(tracked.filter(tracker.hasJob).length,32);
assert(tracked.slice(35).every(tracker.hasJob));

// Verify >128 protected entries are NEVER evicted while unresolved, and prune back to 32 once settled
const bigTracker = createInstanceTracker('linux');
const protectedIds = [];
for (let i = 0; i < 140; i++) {
  const jobId = randomUUID();
  bigTracker.recordSubmit({ entrypoint: `big-${i}.py` }, { jobId, phase: 'QUEUED' });
  if (i < 5) {
    bigTracker.updateJob(jobId, { phase: 'CLOSED', verdict: 'PASSED', cleanup: 'CONFIRMED' });
    bigTracker.markDelivery(jobId, 'RELEASED');
  } else {
    if (i % 3 === 0) bigTracker.updateJob(jobId, { phase: 'CLOSED', verdict: 'PASSED', cleanup: 'CONFIRMED' }); // pending delivery
    else if (i % 3 === 1) bigTracker.updateJob(jobId, { phase: 'CLOSED', verdict: 'INDETERMINATE', cleanup: 'UNKNOWN' });
    protectedIds.push(jobId);
  }
}
assert(protectedIds.every(bigTracker.hasJob));
for (const id of protectedIds) {
  bigTracker.updateJob(id, { phase: 'CLOSED', verdict: 'PASSED', cleanup: 'CONFIRMED' });
  bigTracker.markDelivery(id, 'RELEASED');
}
assert.equal(protectedIds.filter(bigTracker.hasJob).length,32);

tracker.trackWindowsSession('keep', { sessionId: 'a'.repeat(32) });
assert.equal(tracker.ownedSessionCount(), 0);
tracker.trackWindowsSession('prepare', { sessionId: 'a'.repeat(32), state: 'OPEN' });
assert.equal(tracker.isOwnedWindowsSession('a'.repeat(32)), true);
assert.equal(tracker.isOwnedWindowsSession('b'.repeat(32)), false);
tracker.trackWindowsSession('release', { sessionId: 'a'.repeat(32) });
assert.equal(tracker.isOwnedWindowsSession('a'.repeat(32)), false);

console.log('5. Testing cross-process mutex concurrency, empty/corrupt lock recovery & revision conflict...');
// Fresh 0-byte lock must NOT be removed prematurely; must return HARNESS_GATE_BUSY
const freshLockDir = path.join(gateBase, 'freshlock');
fs.mkdirSync(freshLockDir, { recursive: true });
const freshLockFile = path.join(freshLockDir, 'linux.lock');
fs.writeFileSync(freshLockFile, '');
await assert.rejects(
  updateGateState({
    harnessId: 'freshlock',
    role: 'linux',
    baseDir: gateBase,
    readOwnerPolicy,
    expectedRevision: null,
    mutate: cur => ({ ...cur, enabled: true })
  }),
  { code: 'HARNESS_GATE_BUSY' }
);
assert.equal(fs.existsSync(freshLockFile), true);

// Stale 0-byte lock (mtime older than LOCK_STALE_MS) recovers safely
const staleTime = new Date(Date.now() - 10000);
fs.utimesSync(freshLockFile, staleTime, staleTime);
const recoveredEmpty = await updateGateState({
  harnessId: 'freshlock',
  role: 'linux',
  baseDir: gateBase,
  readOwnerPolicy,
  expectedRevision: null,
  mutate: cur => ({ ...cur, enabled: true })
});
assert.equal(recoveredEmpty.enabled, true);

// Stale corrupt JSON lock recovers safely
fs.writeFileSync(freshLockFile, '{corrupt');
fs.utimesSync(freshLockFile, staleTime, staleTime);
const recoveredCorrupt = await updateGateState({
  harnessId: 'freshlock',
  role: 'linux',
  baseDir: gateBase,
  readOwnerPolicy,
  allowUnconditionalPause: true,
  mutate: cur => ({ ...cur, enabled: false })
});
assert.equal(recoveredCorrupt.enabled, false);

// Write stale lock with dead PID and expired timestamp
const lockDir = path.join(gateBase, 'race');
fs.mkdirSync(lockDir, { recursive: true });
const lockFile = path.join(lockDir, 'linux.lock');
fs.writeFileSync(lockFile, JSON.stringify({ pid: 999999, at: Date.now() - 10000 }));
const healed = await updateGateState({
  harnessId: 'race',
  role: 'linux',
  baseDir: gateBase,
  readOwnerPolicy,
  expectedRevision: null,
  mutate: cur => ({ ...cur, enabled: true, subrootsChanged: false })
});
assert.equal(healed.enabled, true);

// Revision conflict check
await assert.rejects(
  updateGateState({
    harnessId: 'race',
    role: 'linux',
    baseDir: gateBase,
    readOwnerPolicy,
    expectedRevision: '0'.repeat(32),
    mutate: cur => ({ ...cur, enabled: false, subrootsChanged: false })
  }),
  { code: 'HARNESS_REVISION_CONFLICT' }
);

// 6 concurrent child processes hammering toggle
const workerScript = path.join(lab, 'race-worker.mjs');
fs.writeFileSync(
  workerScript,
  `import { updateGateState, readGateState } from ${JSON.stringify(pathToFileURL(path.join(rootDir, 'client/base/src/harness-gate.mjs')).href)};
   const [,, baseDir, ownerRoot, idx] = process.argv;
   const readOwnerPolicy = () => ({ version: 1, enabled: true, root: ownerRoot, exclude: [], revision: '${'a'.repeat(32)}' });
   for (let i = 0; i < 4; i++) {
     try {
       await updateGateState({
         harnessId: 'race',
         role: 'linux',
         baseDir,
         readOwnerPolicy,
         allowUnconditionalPause: true,
         mutate: cur => ({ ...cur, enabled: Number(idx) % 2 === 0, subrootsChanged: false })
       });
     } catch (e) {
       if (!['HARNESS_REVISION_CONFLICT', 'HARNESS_GATE_BUSY'].includes(e.code)) throw e;
     }
   }
   const finalState = readGateState({ harnessId: 'race', role: 'linux', formalDev: true, baseDir, readOwnerPolicy });
   if (typeof finalState.enabled !== 'boolean') throw new Error('BAD_FINAL_STATE');`
);
await Promise.all(
  Array.from({ length: 6 }, (_, i) => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [workerScript, gateBase, ownerRoot, String(i)], { stdio: 'inherit' });
    p.once('exit', code => code === 0 ? resolve() : reject(new Error(`race worker exited ${code}`)));
  }))
);
assert.equal(fs.existsSync(lockFile), false);

console.log('6. Testing full MCP stdio protocol (non-UI vs UI hosts, notifications, 4-layer isolation, zero wake, CLI sync)...');
// Build isolated mock runtime dir with real mcp.mjs + real harness-gate.mjs + real panel.html + real SDK
const mcpLab = path.join(lab, 'mcp-lab');
fs.mkdirSync(path.join(mcpLab, 'src'), { recursive: true });
fs.mkdirSync(path.join(mcpLab, 'ui'), { recursive: true });
fs.symlinkSync(sharedNodeModules, path.join(mcpLab, 'node_modules'), 'junction');
for(const [source,target] of [
  ['client/image/mcp.mjs','mcp.mjs'],['windows/image/mcp.mjs','windows.mjs'],
  ['client/image/src/panel-control.mjs','src/panel-control.mjs']
])fs.copyFileSync(path.join(rootDir,source),path.join(mcpLab,target));
// Never permit a regression in capability or input validation to reach a real UAC prompt.
const ctrl=path.join(mcpLab,'src/panel-control.mjs');
const rawControl=fs.readFileSync(ctrl,'utf8');
assert(rawControl.includes("from 'node:child_process'"));
fs.writeFileSync(ctrl,rawControl.replace("from 'node:child_process'","from './owner-fixture.mjs'"));
fs.writeFileSync(path.join(mcpLab,'src/owner-fixture.mjs'),`
  export function execFile(_file,_args,_options,finish){finish(null,'CANCELLED')}
`);
fs.copyFileSync(path.join(rootDir, 'windows/base/cli.mjs'), path.join(mcpLab, 'cli.mjs'));
fs.copyFileSync(path.join(rootDir, 'windows/base/src/harness-gate.mjs'), path.join(mcpLab, 'src/harness-gate.mjs'));
fs.copyFileSync(path.join(rootDir, 'windows/base/ui/panel.html'), path.join(mcpLab, 'ui/panel.html'));

const ownerPolicyFile = path.join(lab, 'owner-policy.json');
fs.writeFileSync(ownerPolicyFile, JSON.stringify(ownerState));
const wakeLogFile = path.join(lab, 'wake-count.log');
fs.writeFileSync(wakeLogFile, '0');
const jobStoreFile = path.join(lab, 'mock-jobs.json');
fs.writeFileSync(jobStoreFile, JSON.stringify({}));

// Patch harness-gate defaultBaseDir in mcpLab ONLY? No! Use a clean loader hook or test LOCALAPPDATA override on child env!
const mockServiceConfig = `
import fs from 'node:fs';
export const roles = ['linux', 'windows'];
export function scopeFromEnv() { return process.env.VH_TEST_ROLE === 'linux' ? 'linux-dev' : 'windows-dev'; }
export function ownerPolicy() {
  try { return JSON.parse(fs.readFileSync(${JSON.stringify(ownerPolicyFile)}, 'utf8')); }
  catch { return null; }
}
`;
const mockAccess = `
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
const wakeLog = ${JSON.stringify(wakeLogFile)};
const jobFile = ${JSON.stringify(jobStoreFile)};
function bumpWake() {
  const n = Number(fs.readFileSync(wakeLog, 'utf8').trim() || '0') + 1;
  fs.writeFileSync(wakeLog, String(n));
}
function readJobs() { return JSON.parse(fs.readFileSync(jobFile, 'utf8')); }
function writeJobs(j) { fs.writeFileSync(jobFile, JSON.stringify(j)); }
export async function call(role, op) {
  bumpWake();
  return { platform: role, scope: role + '-dev', state: 'READY', acceptsDevelopmentJobs: true, dispatchable: false };
}
export async function runningLinuxStatus(){return {platform:'linux',state:'READY',dispatchable:false};}
export async function nodes(options) { return options?.runningOnly ? [await runningLinuxStatus()] : [await call(process.env.VH_TEST_ROLE || 'windows', 'nodeStatus')]; }
const ownerFile = jobFile + '.owner';
export async function windowsSessionControl(action, sessionId, instance) {
  if (!instance) throw Error('Missing process identity');
  if (action === 'prepare' && !fs.existsSync(ownerFile)) {
    fs.writeFileSync(ownerFile, instance, { flag: 'wx' });
    bumpWake();
  }
  if (fs.readFileSync(ownerFile,'utf8') !== instance) {
    throw Object.assign(Error('foreign session'), {code:'HARNESS_SESSION_NOT_OWNED'});
  }
  if (action === 'release' || action === 'reset') fs.unlinkSync(ownerFile);
  return { sessionId: sessionId || '${'c'.repeat(32)}', state: ['prepare','keep'].includes(action)?'OPEN':action.toUpperCase() };
}
export async function submit(input, instance, recheck, signal) {
  if(input.idempotencyKey==='interrupt'){
    fs.appendFileSync(jobFile+'.signals','start ');
    await new Promise(resolve=>{
      const timer=setTimeout(resolve,5000);
      signal.addEventListener('abort',()=>{
        clearTimeout(timer);
        fs.appendFileSync(jobFile+'.signals','stop ');
        resolve();
      },{once:true});
    });
    signal.throwIfAborted();
  }
  if (input.platform==='windows' && !instance) throw Error('Missing submission identity');
  if (input.idempotencyKey === 'k2' && Object.keys(readJobs()).length) {
    return { jobId: Object.keys(readJobs())[0], phase:'QUEUED' };
  }
  bumpWake();
  const jobId = randomUUID();
  const jobs = readJobs();
  jobs[jobId] = { jobId, platform: input.platform, phase: 'RUNNING', verdict: null, cleanup: null, dispatchable: false };
  writeJobs(jobs);
  return { jobId, phase: 'QUEUED', transfer: { uploadId: randomUUID() }, dispatchable: false };
}
export async function lookup(platform, id, action, projectDirectory, options) {
  if(options?.waitMs===60000 && action==='result'){
    fs.appendFileSync(jobFile+'.signals','start ');
    await new Promise(resolve=>{
      const timer=setTimeout(resolve,5000);
      options.signal.addEventListener('abort',()=>{
        clearTimeout(timer);
        fs.appendFileSync(jobFile+'.signals','stop ');
        resolve();
      },{once:true});
    });
  }
  const jobs = readJobs();
  const job = jobs[id] || { jobId: id, platform, phase: 'CLOSED', verdict: 'PASSED', cleanup: 'CONFIRMED', dispatchable: false };
  if (action === 'cancel') {
    job.phase = 'CLOSED';
    job.verdict = 'CANCELLED';
    job.cleanup = 'CONFIRMED';
    job.cleanupSucceeded = true;
    job.cleanupReceipt={targetBinding:{jobId:id},processesZero:true,taskContentsCleared:true,protectedRootVerified:true,success:true};
    jobs[id] = job;
    writeJobs(jobs);
  }
  if (projectDirectory && action==='result' && job.phase==='CLOSED') {
    return {...job,delivery:{state:'RELEASED',jobId:id},saved:{root:projectDirectory}};
  }
  return job;
}
export async function projectCall(q) {
  if (q.action === 'release') return { jobId: q.id, state: 'RELEASED' };
  if (q.action === 'abandon') return { jobId: q.id, state: 'ABANDONED' };
  return { ok: true };
}
export async function projectDownload() { return {}; }
export async function downloadWindowsArtifacts() { return {}; }
`;
fs.writeFileSync(path.join(mcpLab, 'src/service-config.mjs'), mockServiceConfig);
fs.writeFileSync(path.join(mcpLab, 'src/access.mjs'), mockAccess);

async function startMcp({ harness = 'agy', role = 'windows' } = {}) {
  const childEnv = {
    ...process.env,
    LOCALAPPDATA: path.join(lab, 'protocol-data'),
    XDG_STATE_HOME: path.join(lab, 'protocol-data'),
    VH_TEST_ROLE: role
  };
  delete childEnv.VH3_TEST_TRANSPORT;
  const args = [role==='windows'?'windows.mjs':'mcp.mjs', ...(harness ? ['--harness', harness] : [])];
  const child = spawn(process.execPath, args, { cwd: mcpLab, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
  const notifications = [];
  const pending = new Map();
  let nextId = 0;
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', line => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(Object.assign(new Error(msg.error.message), { rpcError: msg.error }));
      else resolve(msg.result);
    } else if (msg.method) {
      notifications.push(msg);
    }
  });
  const req = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const notify = (method, params = {}) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  };
  const close = async () => {
    child.stdin.end();
    await new Promise(resolve => child.once('close', resolve));
  };
  return { child, req, notify, notifications, close, requestId:()=>nextId };
}

// 60. Formal dev mode missing --harness argument fails closed!
const missingArgMcp = await startMcp({ harness: null, role: 'linux' });
await missingArgMcp.req('initialize', {
  protocolVersion: '2025-11-25',
  capabilities: {},
  clientInfo: { name: 'missing-arg-test', version: '1.0' }
});
missingArgMcp.notify('notifications/initialized');
await delay(50);
const missingStatus = await missingArgMcp.req('tools/call', { name: 'review_environment_status', arguments: {} });
assert.equal(JSON.parse(missingStatus.content[0].text).currentBlock, 'HARNESS_ID_REQUIRED');
const missingSubmit = await missingArgMcp.req('tools/call', {
  name: 'submit_review',
  arguments: { platform: 'linux', source: projA, entrypoint: 'main.py', idempotencyKey: 'k0' }
});
assert.equal(missingSubmit.isError, true);
assert.equal(JSON.parse(missingSubmit.content[0].text).code, 'HARNESS_ID_REQUIRED');
assert.equal(Number(fs.readFileSync(wakeLogFile, 'utf8')), 0);
// Test SDK notification and transport EOF independently. No actual job or controller.
const marker=jobStoreFile+'.signals';
fs.writeFileSync(marker,'');
async function signals(expected){
  for(let i=0;i<100 && fs.readFileSync(marker,'utf8')!==expected;i++)await delay(20);
  assert.equal(fs.readFileSync(marker,'utf8'),expected);
}
const waitArgs={platform:'linux',id:'11111111-1111-4111-8111-111111111111',waitMs:60000};
for(const waitMs of [-1,0.5,60001]){
  const invalid=await missingArgMcp.req('tools/call',{name:'get_review_result',arguments:{...waitArgs,waitMs}})
    .catch(e=>({isError:e.rpcError?.code===-32602}));
  assert.equal(invalid.isError,true);
}
const observe=()=>missingArgMcp.req('tools/call',{name:'get_review_result',arguments:waitArgs});
void observe().catch(()=>{});
await signals('start ');
missingArgMcp.notify('notifications/cancelled',{requestId:missingArgMcp.requestId()});
await signals('start stop ');
void observe().catch(()=>{});
await signals('start stop start ');
await missingArgMcp.close();
await signals('start stop start stop ');
assert.equal(fs.readFileSync(jobStoreFile,'utf8'),'{}');
console.log('PASS wait bounds, SDK cancellation and stdio EOF abort observation');

// 6a. Non-UI host (Codex CLI style): must NOT expose panel tools or emit list_changed
const nonUi = await startMcp({ harness: 'codex', role: 'linux' });
const nonUiInit = await nonUi.req('initialize', {
  protocolVersion: '2025-11-25',
  capabilities: {},
  clientInfo: { name: 'codex-cli', version: '1.0' }
});
assert(nonUiInit.capabilities.tools);
nonUi.notify('notifications/initialized');
await delay(50);
assert.equal(nonUi.notifications.length, 0);
const nonUiTools = await nonUi.req('tools/list');
assert.equal(nonUiTools.tools.some(t => t.name.startsWith('vh_')), false);
const nonUiResources = await nonUi.req('resources/list');
assert.equal(nonUiResources.resources.length, 0);
const deniedCall = await nonUi.req('tools/call', { name: 'vh_panel_toggle', arguments: { enabled: true } });
assert.equal(deniedCall.isError, true);
assert((await nonUi.req('tools/call',{name:'vh_panel_open_owner',arguments:{}})).isError);
await nonUi.close();

// 6b. Use actual stdio servers with fixture-only policy and transport.
async function boot(role,harness='agy'){
  const peer=await startMcp({role,harness});
  await peer.req('initialize',{protocolVersion:'2025-11-25',
    capabilities:{extensions:{'io.modelcontextprotocol/ui':{mimeTypes:['text/html;profile=mcp-app']}}},
    clientInfo:{name:'fixture',version:'1.0'}});
  peer.notify('notifications/initialized');
  peer.call=(name,args={})=>peer.req('tools/call',{name,arguments:args});
  peer.data=async(name,args={})=>{
    const res=await peer.call(name,args);
    assert(!res.isError,JSON.stringify(res.content));
    return res.structuredContent??JSON.parse(res.content[0].text);
  };
  peer.reject=async(name,args,code)=>{
    const res=await peer.call(name,args);
    assert.equal(res.isError,true);
    assert.equal(JSON.parse(res.content[0].text).code,code);
  };
  return peer;
}
const linux=await boot('linux'),winA=await boot('windows'),winB=await boot('windows');
const listed=(await linux.req('tools/list')).tools;
assert.equal(listed.filter(x=>x.name==='vh_harness_panel').length,1);
const entry=listed.find(x=>x.name==='vh_harness_panel');
assert.equal(entry.title,'VirtualHypo');
assert.deepEqual(entry._meta['com.google.antigravity/ui'].entrypoints,[{type:'aux_pane',title:'VirtualHypo'}]);
assert.equal(listed.filter(x=>x.name.startsWith('vh_panel_')).length,4);
assert.deepEqual(entry._meta.ui.visibility,['model','app']);
assert.equal(entry.annotations.readOnlyHint,true);
assert(!listed.some(x=>x.name==='vh_panel_cancel_job'));
for(const tool of listed.filter(x=>x.name.startsWith('vh_panel_')))assert.deepEqual(tool._meta.ui.visibility,['app']);
assert(linux.notifications.some(n=>n.method==='notifications/tools/list_changed'));
assert(linux.notifications.some(n=>n.method==='notifications/resources/list_changed'));
const read=await linux.req('resources/read',{uri:entry._meta.ui.resourceUri});
assert((await linux.call('vh_panel_open_owner',{path:'invalid'})).isError);
assert.equal(read.contents[0].mimeType,'text/html;profile=mcp-app');
assert(read.contents[0].text.includes('<title>VirtualHypo</title>'));
assert(!(await winA.req('tools/list')).tools.some(x=>x.name.startsWith('vh_')));
assert((await winA.req('tools/list')).tools.some(x=>x.name==='windows_harness_session'));
for(const id of ['opencode','deepseek','codex']){
  const peer=await boot('linux',id);
  const ui=(await peer.req('tools/list')).tools.filter(x=>x.name==='vh_harness_panel');
  assert.equal(ui.length,id==='codex'?1:0);
  if(ui.length)assert(!ui[0]._meta['com.google.antigravity/ui']);
  await peer.close();
}
const state='vh_panel_state', toggle='vh_panel_toggle', roots='vh_panel_subroots';
const initial=await linux.data('vh_harness_panel');
assert.equal(initial.roles.linux.status,'UNINITIALIZED_PAUSED');
assert.equal(initial.roles.windows.status,'UNINITIALIZED_PAUSED');
assert(!('instance' in initial.roles.windows));
const submit=(platform,key)=>({platform,source:projA,entrypoint:'main.py',idempotencyKey:key});
await winA.reject('submit_review',submit('windows','paused'),'HARNESS_PAUSED');
assert((await linux.call(toggle,{role:'windows',revision:null,enabled:false,cancelRunning:true})).isError);
fs.writeFileSync(ownerPolicyFile,JSON.stringify({...ownerState,enabled:false}));
await linux.reject(toggle,{role:'windows',revision:null,enabled:true},'OWNER_DISABLED');
assert.equal((await winA.data('review_environment_status')).currentBlock,'OWNER_DISABLED');
fs.writeFileSync(ownerPolicyFile,JSON.stringify(ownerState));
const enabled=await linux.data(toggle,{role:'windows',revision:null,enabled:true});
assert(!enabled.roles.linux.effective && enabled.roles.windows.effective);
await linux.data(roots,{role:'windows',revision:enabled.roles.windows.revision,subroots:['project-a']});
await winA.reject('submit_review',{...submit('windows','out'),source:projB},'HARNESS_OUTSIDE_SCOPE');
await linux.data(state);
assert.equal(Number(fs.readFileSync(wakeLogFile,'utf8')),0);
const session='windows_harness_session';
const interrupted=await boot('windows');
fs.writeFileSync(marker,'');
const interrupt=()=>interrupted.call('submit_review',submit('windows','interrupt')).catch(()=>{});
void interrupt();
await signals('start ');
interrupted.notify('notifications/cancelled',{requestId:interrupted.requestId()});
await signals('start stop ');
void interrupt();
await signals('start stop start ');
await interrupted.close();
await signals('start stop start stop ');
assert.equal(fs.readFileSync(jobStoreFile,'utf8'),'{}');
console.log('PASS submit SDK notification and stdin EOF interrupt before acceptance');
const {sessionId}=await winA.data(session,{action:'prepare'});
await winA.data(session,{action:'keep',sessionId});
for(const action of ['prepare','keep','release','reset']){
  await winB.reject(session,action==='prepare'?{action}:{action,sessionId},'HARNESS_SESSION_NOT_OWNED');
}
const job=await winA.data('submit_review',submit('windows','k2'));
const replay=await winB.data('submit_review',submit('windows','k2'));
assert.equal(job.jobId,replay.jobId);
await winB.reject('cancel_review',{id:job.jobId,platform:'windows'},'JOB_NOT_OWNED_BY_INSTANCE');
await linux.data(toggle,{role:'windows',enabled:false,revision:null});
await winB.reject(session,{action:'release',sessionId},'HARNESS_SESSION_NOT_OWNED');
for(const action of ['keep','reset'])await winA.reject(session,{action,sessionId},'HARNESS_PAUSED');
await winA.reject(session,{action:'prepare'},'HARNESS_PAUSED');
assert.equal(JSON.parse(fs.readFileSync(jobStoreFile,'utf8'))[job.jobId].phase,'RUNNING');
const cancelled=await winA.data('cancel_review',{id:job.jobId,platform:'windows'});
assert.equal(cancelled.verdict,'CANCELLED');
assert(cancelled.cleanupReceipt.processesZero&&cancelled.cleanupReceipt.taskContentsCleared&&cancelled.cleanupReceipt.protectedRootVerified);
const settled=await winA.data('get_review_result',{id:job.jobId,platform:'windows',projectDirectory:projA});
assert.equal(settled.delivery.state,'RELEASED');
assert.equal(settled.saved.root,projA);
await winA.data(session,{action:'release',sessionId});
await winA.reject(session,{action:'release',sessionId},'HARNESS_SESSION_NOT_OWNED');
await winA.close();await winB.close();
await linux.data(toggle,{role:'linux',enabled:true,revision:null});
const coldCount=fs.readFileSync(wakeLogFile,'utf8');
assert.equal((await linux.data('review_environment_status',{platform:'linux'})).state,'READY');
assert.equal(fs.readFileSync(wakeLogFile,'utf8'),coldCount);
const ljob=await linux.data('submit_review',submit('linux','l1'));
const second=await boot('linux');
await second.data(state);
await linux.data(toggle,{role:'linux',enabled:false,revision:null});
assert.equal(JSON.parse(fs.readFileSync(jobStoreFile,'utf8'))[ljob.jobId].phase,'RUNNING');
await linux.data('cancel_review',{platform:'linux',id:ljob.jobId});
assert.equal(JSON.parse(fs.readFileSync(jobStoreFile,'utf8'))[ljob.jobId].verdict,'CANCELLED');
const delivery=await linux.data('get_review_result',{id:ljob.jobId,platform:'linux',projectDirectory:projA});
assert.equal(delivery.delivery.state,'RELEASED');
assert.equal(delivery.saved.root,projA);
await second.close();await linux.close();

// 6d. CLI harness-gate command integration
console.log('7. Testing cli.mjs harness-gate integration...');
const cliEnv = {
  ...process.env,
  LOCALAPPDATA: path.join(lab, 'local-appdata'),
  XDG_STATE_HOME: path.join(lab, 'local-appdata'),
  VH_TEST_ROLE: 'windows'
};
for (const args of [
  ['cli.mjs', 'harness-gate', 'opencode', 'windows', 'status'],
  ['cli.mjs', 'harness-gate', 'opencode', 'windows', 'resume'],
  ['cli.mjs', 'harness-gate', 'opencode', 'windows', 'allow-add', 'project-b'],
  ['cli.mjs', 'harness-gate', 'opencode', 'windows', 'allow-remove', 'project-b'],
  ['cli.mjs', 'harness-gate', 'opencode', 'windows', 'allow-clear'],
  ['cli.mjs', 'harness-gate', 'opencode', 'windows', 'pause']
]) {
  const res = spawnSync(process.execPath, args, { cwd: mcpLab, env: cliEnv, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
}
const opencodeFinal = await runCliGateCommand({
  argv: ['opencode', 'windows', 'status'],
  role: 'windows',
  baseDir: gateBase,
  readOwnerPolicy
});
assert.equal(opencodeFinal.enabled, false);
assert.deepEqual(opencodeFinal.subroots, []);

console.log('8. Testing real rendered access.mjs.in lookupIfRunning zero-wake path (Linux & Windows)...');
for (const roleName of ['linux', 'windows']) {
  const accLab = path.join(lab, `real-access-${roleName}`);
  fs.mkdirSync(path.join(accLab, 'src'), { recursive: true });
  const srcDir = path.join(rootDir, roleName, 'base', 'src');
  for (const name of ['local-protocol.mjs', 'e-profile.mjs.in', 'task-model.mjs', 'request.mjs', 'project-model.mjs', 'access.mjs.in']) {
    let txt = fs.readFileSync(path.join(srcDir, name), 'utf8');
    txt = txt.replace(/@@VH_GUID_\d+@@/g, '00000000-0000-4000-8000-000000000001');
    txt = txt.replace(/@@VH_HEX_\d+@@/g, 'a'.repeat(64));
    txt = txt.replace(/@@VH_[A-Z0-9_]+@@/g, 'Synthetic');
    const outName = name.endsWith('.in') ? name.slice(0, -3) : name;
    fs.writeFileSync(path.join(accLab, 'src', outName), txt);
  }
  fs.writeFileSync(path.join(accLab,'src','handoff.mjs'),'export async function waitTurn(){throw Error("unexpected wait")}');
  fs.writeFileSync(
    path.join(accLab, 'src', 'service-config.mjs'),
    `export const roles = ['linux', 'windows'];
     export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
     export function checkRole(r){ if(!roles.includes(r)) throw Error('INVALID_PLATFORM'); }
     export function scopeFromEnv(){ return ${JSON.stringify(roleName + '-dev')}; }
     export function ownerEnabled(){ return true; }
     export function requireOwnerEnabled(){ return { enabled: true }; }`
  );
  fs.writeFileSync(
    path.join(accLab, 'src', 'dev-demand.mjs'),
    `globalThis.__wakeCount = (globalThis.__wakeCount || 0) + 1;
     export async function wake(){ globalThis.__wakeCount++; throw Error('MUST_NOT_WAKE_LINUX'); }`
  );
  fs.writeFileSync(
    path.join(accLab, 'src', 'windows-demand.mjs'),
    `export async function readWindowsLifecycle(){ return { Phase: 'RECOVERED' }; }
     export async function requireWindowsControlRunning(){ globalThis.__roCheck++; throw Object.assign(Error('SCM_NOT_RUNNING'), { code: 'SCM_NOT_RUNNING' }); }
     export async function wakeWindows(){ globalThis.__wakeCount++; throw Error('MUST_NOT_WAKE_WINDOWS'); }`
  );
  fs.writeFileSync(
    path.join(accLab, 'src', 'er-lifecycle.mjs'),
    `export async function requireRunning(){ globalThis.__roCheck++; throw Object.assign(Error('SCM_NOT_RUNNING'), { code: 'SCM_NOT_RUNNING' }); }`
  );
  globalThis.__wakeCount = 0;
  globalThis.__roCheck = 0;
  const realAccess = await import(pathToFileURL(path.join(accLab, 'src', 'access.mjs')).href);
  await assert.rejects(realAccess.lookupIfRunning(roleName, randomUUID()), { code: 'SCM_NOT_RUNNING' });
  assert.equal(globalThis.__wakeCount, 0, `${roleName} lookupIfRunning must never wake`);
  assert.equal(globalThis.__roCheck, 1, `${roleName} lookupIfRunning must run read-only check`);
}

console.log('9. Auditing deployment copies (Linux/Windows image parity, Windows session features, manifest checks)...');
const linuxImageMcp = fs.readFileSync(path.join(rootDir, 'linux/image/Controller/mcp.mjs'), 'utf8');
const winImageMcp = fs.readFileSync(path.join(rootDir, 'windows/image/mcp.mjs'), 'utf8');
for (const [label, src] of [['linux/image/Controller/mcp.mjs', linuxImageMcp], ['client/image/mcp.mjs',fs.readFileSync(path.join(rootDir,'client/image/mcp.mjs'),'utf8')]]) {
  assert.equal(src.includes('?? lookup'), false, `${label} must not contain ?? lookup fallback`);
  assert(!/lookupIfRunning|vh_panel_cancel_job|refreshActive/.test(src),label);
}
assert(winImageMcp.includes("'windows_harness_session'"), 'windows/image/mcp.mjs must preserve windows_harness_session');
assert(winImageMcp.includes('windowsSessionControl'), 'windows/image/mcp.mjs must preserve windowsSessionControl');
assert(winImageMcp.includes('taskContentsCleared'), 'windows/image/mcp.mjs must preserve Windows cleanupReceipt fields');
assert(winImageMcp.includes('protectedRootVerified'), 'windows/image/mcp.mjs must preserve Windows protectedRootVerified');
assert(fs.readFileSync(path.join(rootDir, 'linux/image/Controller/src/access.mjs.in'), 'utf8').includes('export async function lookupIfRunning('));
const winImageAccess = fs.readFileSync(path.join(rootDir, 'windows/image/src/access.mjs.in'), 'utf8');
assert(winImageAccess.includes('export async function lookupIfRunning('));
assert(winImageAccess.includes('export async function windowsSessionControl('));
const winHarnessPs1 = fs.readFileSync(path.join(rootDir, 'windows/image/deploy/windows-harness.ps1.in'), 'utf8');
for (const rel of ['src\\access.mjs', 'src\\harness-gate.mjs', 'ui\\panel.html', 'deploy\\windows-harness.ps1']) {
  assert(winHarnessPs1.includes(rel), `windows-harness.ps1.in must verify ${rel}`);
}
const winOpenSessionPs1 = fs.readFileSync(path.join(rootDir, 'windows/image/deploy/windows-open-session.ps1.in'), 'utf8');
for (const rel of ['src\\access.mjs', 'src\\harness-gate.mjs', 'ui\\panel.html', 'deploy\\windows-harness.ps1']) {
  assert(winOpenSessionPs1.includes(rel), `windows-open-session.ps1.in must require ${rel}`);
}
assert(winOpenSessionPs1.includes('(?:deploy|src|adapter|build|ui)'), 'windows-open-session.ps1.in regex must permit ui\\');
const linuxDevCommon = fs.readFileSync(path.join(rootDir, 'linux/image/Adapter/dev-common.ps1.in'), 'utf8');
assert(linuxDevCommon.includes('(Controller|Adapter|A1C)/([a-zA-Z0-9_.@+/-]+)'), 'linux VerifyFiles must match the installed role');
assert(winOpenSessionPs1.includes('src\\windows-business.mjs'));
assert(fs.readFileSync(path.join(rootDir,'client/image/src/access.mjs.in'),'utf8').includes('clientByRole'));

fs.rmSync(lab, { recursive: true, force: true });
console.log('ALL V3.0.5 HARNESS PANEL CHECKS PASSED');
