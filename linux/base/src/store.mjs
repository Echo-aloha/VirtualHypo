import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { hash, roles, spec as normalizeSpec, verifySnapshot } from './request.mjs';

// Each instance opens exactly one node's database. All state transitions use compare-and-set.
export class NodeStore {
  constructor(platform, filename) {
    if (!roles.includes(platform)) throw new Error('UNKNOWN_PLATFORM');
    this.platform = platform;
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA synchronous=FULL;
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, idem TEXT UNIQUE, digest TEXT NOT NULL, spec TEXT NOT NULL, files TEXT,
        phase TEXT NOT NULL, owner TEXT, cancel INTEGER NOT NULL DEFAULT 0, binding TEXT, result TEXT,
        receipt TEXT, diagnostic TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_active ON jobs ((1))
        WHERE phase NOT IN ('QUEUED','DONE','CANCELLED_BEFORE_RUN');
    `);
  }

  submit(input, files) {
    const spec = normalizeSpec(input);
    if (spec.platform !== this.platform) throw new Error('NODE_MISMATCH');
    verifySnapshot(files, spec.entrypoint);
    const digest = hash(JSON.stringify([spec, files.map(f => [f.path, f.sha256])]));
    const id = randomUUID();
    this.db.prepare(`INSERT INTO jobs(id,idem,digest,spec,files,phase) VALUES (?,?,?,?,?,'QUEUED')
      ON CONFLICT(idem) DO NOTHING`).run(id, spec.idempotencyKey, digest, JSON.stringify(spec), JSON.stringify(files));
    const row = spec.idempotencyKey === null ? {id, digest} :
      this.db.prepare('SELECT id,digest FROM jobs WHERE idem=?').get(spec.idempotencyKey);
    if (row.digest !== digest) throw new Error('IDEMPOTENCY_CONFLICT');
    return this.result(row.id);
  }

  node() {
    const active = this.db.prepare("SELECT id,phase,diagnostic FROM jobs WHERE phase NOT IN ('QUEUED','DONE','CANCELLED_BEFORE_RUN')").get();
    const {count} = this.db.prepare("SELECT count(*) AS count FROM jobs WHERE phase='QUEUED'").get();
    return {platform: this.platform, queued: count, active: active ?? null};
  }

  claim() {
    const row = this.db.prepare(`UPDATE jobs SET phase='BINDING',owner=? WHERE id=(
      SELECT id FROM jobs WHERE phase='QUEUED' ORDER BY rowid LIMIT 1
    ) AND NOT EXISTS(SELECT 1 FROM jobs WHERE phase NOT IN ('QUEUED','DONE','CANCELLED_BEFORE_RUN'))
    RETURNING id,spec,files,owner`).get(randomUUID());
    return row && {id: row.id, owner: row.owner, spec: JSON.parse(row.spec), files: JSON.parse(row.files)};
  }

  cancel(id) {
    this.db.prepare(`UPDATE jobs SET cancel=1,
      files=CASE WHEN phase='QUEUED' THEN NULL ELSE files END,
      phase=CASE WHEN phase='QUEUED' THEN 'CANCELLED_BEFORE_RUN' ELSE phase END
      WHERE id=? AND phase IN ('QUEUED','BINDING','EXECUTING')`).run(id);
    return this.result(id);
  }

  cancelRequested(id) {
    return this.db.prepare('SELECT cancel FROM jobs WHERE id=?').get(id)?.cancel === 1;
  }

  beginRun(id, owner, binding) {
    // Cancellation before sending the run frame needs no guest cleanup.
    const updated = this.db.prepare(`UPDATE jobs SET binding=?,
      phase=CASE WHEN cancel=1 THEN 'CANCELLED_BEFORE_RUN' ELSE 'EXECUTING' END,
      files=CASE WHEN cancel=1 THEN NULL ELSE files END WHERE id=? AND owner=? AND phase='BINDING' RETURNING phase`)
      .get(JSON.stringify(binding), id, owner);
    if (!updated) throw new Error('STALE_CLAIM');
    return updated.phase === 'EXECUTING';
  }

  commitResult(id, result) {
    const phase = result.holdReason ? 'RESULT_HELD' : 'RESULT_STORED';
    const write = this.db.prepare("UPDATE jobs SET result=?,files=NULL,phase=? WHERE id=? AND phase='EXECUTING'");
    if (!write.run(JSON.stringify(result), phase, id).changes) throw new Error('STALE_RESULT');
  }

  beginCleanup(id) {
    if (!this.db.prepare("UPDATE jobs SET phase='CLEANING' WHERE id=? AND phase='RESULT_STORED'").run(id).changes) {
      throw new Error('STALE_CLEANUP');
    }
  }

  finish(id, receipt, ok) {
    const phase = ok ? 'DONE' : receipt.cleanupSucceeded === false ? 'CLEANUP_FAILED' : 'CLEANUP_UNCONFIRMED';
    if (!this.db.prepare("UPDATE jobs SET phase=?,receipt=? WHERE id=? AND phase='CLEANING'")
      .run(phase, JSON.stringify(receipt), id).changes) throw new Error('STALE_RECEIPT');
  }

  confirmRecovered(id, receipt) {
    const write = this.db.prepare(`UPDATE jobs SET phase='DONE',receipt=?
      WHERE id=? AND phase IN ('CLEANING','CLEANUP_UNCONFIRMED')`);
    if (!write.run(JSON.stringify(receipt), id).changes) throw new Error('STALE_RECOVERY');
  }

  fault(id, owner, error) {
    const detail = {code: error.code ?? error.name, message: String(error.message).slice(0, 4096)};
    this.db.prepare("UPDATE jobs SET diagnostic=? WHERE id=? AND owner=? AND phase NOT IN ('QUEUED','DONE','CANCELLED_BEFORE_RUN')")
      .run(JSON.stringify(detail), id, owner);
  }

  result(id, includeBytes = false) {
    const row = this.db.prepare('SELECT phase,cancel,result,receipt,diagnostic FROM jobs WHERE id=?').get(id);
    if (!row) throw new Error('JOB_NOT_FOUND');
    const result = JSON.parse(row.result) ?? {};
    const receipt = JSON.parse(row.receipt);
    if (!includeBytes && result.artifacts) {
      result.artifacts = result.artifacts.map(({content, ...metadata}) => metadata);
    }
    const cleanupSucceeded = row.phase === 'DONE' ? true : row.phase === 'CLEANUP_FAILED' ? false : null;
    const passed = row.phase === 'DONE' && result.status === 'completed' && result.exitCode === 0 &&
      result.missingArtifacts?.length === 0;
    return {id, platform: this.platform, phase: row.phase, status: result.status ??
      (row.phase === 'CANCELLED_BEFORE_RUN' ? 'cancelled' : 'pending'),
      exitCode: null, ...result, passed, cancelRequested: row.cancel === 1, cleanupSucceeded,
      cleanupReceipt: receipt, diagnostic: JSON.parse(row.diagnostic)};
  }

  binding(id) {
    return JSON.parse(this.db.prepare('SELECT binding FROM jobs WHERE id=?').get(id)?.binding ?? 'null');
  }

  // BINDING precedes even the durable run intent. A stopped sole worker can safely release only this phase.
  recoverUnsent(id) {
    return this.db.prepare(`UPDATE jobs SET phase=CASE WHEN cancel=1 THEN 'CANCELLED_BEFORE_RUN' ELSE 'QUEUED' END,
      files=CASE WHEN cancel=1 THEN NULL ELSE files END,owner=NULL,diagnostic=NULL WHERE id=? AND phase='BINDING'`).run(id).changes === 1;
  }
}
