import { randomBytes, randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { digest, requireThat, TaskError } from './task-model.mjs';

export function existing(file, timeout = 1000) {
  const st = lstatSync(file);
  requireThat(st.isFile() && st.nlink === 1 && realpathSync(file) === file && st.size,
    'INVALID_FIXTURE_FILE', 'STORAGE');
  const db = new DatabaseSync(pathToFileURL(file).href + '?mode=rw', {timeout});
  db.exec('PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF');
  return db;
}
export function association(config) {
  const {scope, deployment, dbId} = config;
  return digest({scope, deployment, dbId});
}
export function seal(config, checkpoint) {
  const {dbId,seq,eventId,controllerEpoch} = checkpoint;
  const data = {dbId,seq,eventId,controllerEpoch, nodeId: config.deployment.nodeId, deployment: association(config)};
  return JSON.stringify({...data, checksum: digest(data)});
}
export const paths = ({root, deployment}) => {
  const dir = path.join(root, deployment.platform);
  return Object.fromEntries(['gate','anchor','checkpoint','peer'].map(k => [k, path.join(dir, k + '.sqlite')]));
};

function unwrap(config, text) {
  const {checksum, ...data} = JSON.parse(text);
  requireThat(checksum === digest(data) && data.dbId === config.dbId &&
    data.nodeId === config.deployment.nodeId && data.deployment === association(config),
  'CHECKPOINT_IDENTITY', 'STORAGE');
  return data;
}

// The gate lives for exactly one process lifetime. The peer serializes authorization and
// effects against the same grant row as takeover. No lock is shared across nodes.
export class FixtureAuthority {
  #gate;
  #anchor;
  #checkpoint;
  #stable;
  #config;
  #fault;
  constructor(config, fault = () => {}) {
    const files = paths(config);
    this.#config = config;
    this.#fault = fault;
    try {
      // Block old-grant authorization before acquiring a newly vacant gate. A peer
      // operation already inside its authorization transaction finishes first.
      this.#anchor = existing(files.anchor);
      this.#anchor.exec('BEGIN IMMEDIATE');
      try {
        this.#gate = existing(files.gate, 0);
        this.#gate.exec('BEGIN EXCLUSIVE');
      } catch (e) {
        if ((e.errcode & 255) === 5) throw new TaskError('INSTANCE_BUSY', 'OWNERSHIP', e);
        throw e;
      }
      requireThat(this.#gate.prepare('SELECT deployment FROM gate').get()?.deployment === association(config),
        'GATE_IDENTITY','OWNERSHIP');
      this.#checkpoint = existing(files.checkpoint);
      const row = this.#row();
      this.#stable = row.stable;
      this.checkpoint = unwrap(config, row.stable);
      this.#verifyCopy(row);
      const controllerEpoch = row.epoch + 1;
      this.owner = {controllerEpoch, controllerInstanceId: randomUUID()};
      this.ticket = randomBytes(32).toString('hex');
      const changed = this.#anchor.prepare('UPDATE authority SET epoch=?, instance=?, proof=? WHERE k=1 AND epoch=?')
        .run(controllerEpoch, this.owner.controllerInstanceId, digest(this.ticket), row.epoch);
      requireThat(changed.changes === 1, 'STALE_GRANT', 'OWNERSHIP');
      this.#anchor.exec('COMMIT');
    } catch (e) { this.close(); throw e; }
  }
  #row() { return this.#anchor.prepare('SELECT * FROM authority WHERE k=1').get(); }
  #verifyCopy(row) {
    const text = this.#checkpoint.prepare('SELECT body FROM watermark WHERE k=1').get()?.body;
    requireThat(text && (text === row.stable || text === row.pending), 'CHECKPOINT_DIVERGED', 'STORAGE');
    unwrap(this.#config, text);
    return text;
  }
  // Only two heads are admissible after a crash: previous stable, or the exact prepared event.
  reconcile(head) {
    const row = this.#row();
    const text = seal(this.#config, head);
    const copy = this.#verifyCopy(row);
    requireThat(text === row.stable || text === row.pending, 'UNEXPLAINED_DB_HEAD', 'STORAGE');
    if (text === row.stable) {
      requireThat(copy === row.stable, 'CHECKPOINT_AHEAD', 'STORAGE');
      this.#anchor.exec('UPDATE authority SET pending=NULL WHERE k=1');
    } else this.publish(text);
  }
  prepare(head, code) {
    const text = seal(this.#config, head);
    const row = this.#row();
    requireThat(this.#verifyCopy(row) === this.#stable && !row.pending &&
      row.proof === digest(this.ticket) && row.stable === this.#stable, 'CHECKPOINT_DIVERGED', 'STORAGE');
    if (text === this.#stable) return null;
    this.#anchor.prepare('UPDATE authority SET pending=? WHERE k=1').run(text);
    if (code === 'CLEANUP_CONFIRMED') this.#fault('verdict');
    return {text, code};
  }
  publish(value) {
    if (!value) return;
    const {text, code} = typeof value === 'string' ? {text: value} : value;
    if (code === 'SUBMITTED') this.#fault('dbCommitted');
    this.#checkpoint.exec('BEGIN IMMEDIATE');
    const change = this.#checkpoint.prepare('UPDATE watermark SET body=? WHERE k=1').run(text);
    requireThat(change.changes === 1, 'CHECKPOINT_MISSING', 'STORAGE');
    if (code === 'SUBMITTED') this.#fault('checkpointWrite');
    this.#checkpoint.exec('COMMIT');
    const done = this.#anchor.prepare('UPDATE authority SET stable=?,pending=NULL WHERE k=1 AND pending=?')
      .run(text, text);
    requireThat(done.changes === 1, 'CHECKPOINT_DIVERGED', 'STORAGE');
    this.#stable = text;
  }
  close() {
    try {
      if (this.#anchor?.isTransaction) this.#anchor.exec('ROLLBACK');
      if (this.ticket) this.#anchor.prepare('UPDATE authority SET proof=NULL WHERE proof=?').run(digest(this.ticket));
    } finally {
      this.#checkpoint?.close();
      this.#anchor?.close();
      this.#gate?.close();
    }
  }
}
