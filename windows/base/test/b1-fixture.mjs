import { randomUUID as id } from 'node:crypto';
import { closeSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hash } from '../src/request.mjs';
import { digest } from '../src/task-model.mjs';
import { catalog, ddl, location, version } from '../src/task-schema.mjs';
import { TaskStore } from '../src/task-store.mjs';

const principals = new WeakMap();
export const alice = {}, bob = {}, maintainer = {};
principals.set(maintainer, 'S-1-5-21-100-200-300-1003');
principals.set(alice, 'S-1-5-21-100-200-300-1001');
principals.set(bob, 'S-1-5-21-100-200-300-1002');
export const connect = options => new TaskStore(options, context => principals.get(context), context => context === maintainer);
export const restart = (options, checkpoint) => ({...options, checkpoint,
  owner: {controllerInstanceId: id(), controllerEpoch: options.owner.controllerEpoch + 1}});
export const observation = {power: 'RUNNING', agentHealth: 'HEALTHY', offline: true, capacity: true, exclusive: true};
export const peer = () => ({bootId: id(), agentInstanceId: id()});
export const file = (path = 'main.py', data = 'fixture') => ({path, content: Buffer.from(data).toString('base64'),
  size: Buffer.byteLength(data), sha256: hash(data)});
export const request = (platform = 'linux', idempotencyKey = 'k') =>
  ({platform, idempotencyKey, entrypoint: 'main.py', artifacts: ['out.txt']});
export const submit = (s, key, platform, ctx = alice) => s.submit(ctx, request(platform, key), [file()]);
const stream = {text: 'OK', totalBytes: 2, truncated: false};
export const result = (targetBinding, patch) => ({targetBinding, execution: 'SUCCEEDED', exitCode: 0,
  reason: 'EXIT', stdout: stream, stderr: {text: '', totalBytes: 0, truncated: false},
  files: [file('out.txt')], ...patch});
export const receipt = (targetBinding, j, patch) => ({targetBinding, receiptVersion: 1, receiptId: id(),
  manifestDigest: j.manifestDigest, resultDigest: j.resultDigest, cleanupOpId: j.cleanupOpId,
  startedAt: Date.now(), endedAt: Date.now(), supervisorId: j.attemptId, processesZero: true,
  workspaceRemoved: true, protectedRootVerified: true, success: true, error: null, source: 'SYNTHETIC_PEER', ...patch});

export function initialize(root, platform = 'linux', configGeneration = 1) {
  const lab = realpathSync(process.cwd());
  if (!['B1-verify','B2-verify'].includes(path.basename(lab)) || path.basename(path.dirname(lab)) !== 'test-output' ||
      path.dirname(root) !== lab || !path.basename(root).startsWith('run-') ||
      realpathSync(root) !== root) throw Error('isolated lab only');
  const deployment = {nodeId: id(), vmId: id(), platform, configGeneration, resourcePolicyVersion: 1};
  const owner = {controllerInstanceId: id(), controllerEpoch: 1};
  const dbId = id(), eventId = id();
  const file = location(root, deployment);
  mkdirSync(path.dirname(file), {recursive: true});
  if (realpathSync(path.dirname(file)) !== path.dirname(file)) throw Error('redirected path');
  closeSync(openSync(file, 'wx'));
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; BEGIN IMMEDIATE; PRAGMA user_version=' + version);
    db.exec(ddl);
    db.prepare('INSERT INTO schema_version VALUES(1,?,?,?,?,?,?,?,?)').run(dbId, version, version,
      digest(ddl), Date.now(), 'B1_ISOLATED', JSON.stringify(deployment), catalog(db));
    db.prepare("INSERT INTO node_state VALUES(1,?,?,'UNKNOWN','UNKNOWN',NULL,'CLOSED','INIT',1)")
      .run(owner.controllerInstanceId, owner.controllerEpoch);
    db.prepare(`INSERT INTO state_events(eventId,at,actor,code,beforeState,afterState)
      VALUES(?,?,'FIXTURE','INIT','{}',?)`).run(eventId, Date.now(), JSON.stringify({owner, deployment}));
    db.exec('COMMIT');
  } finally { db.close(); }
  return {root, deployment, owner, dbId, checkpoint: {dbId, seq: 1, eventId, controllerEpoch: 1}};
}
