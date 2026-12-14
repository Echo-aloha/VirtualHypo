import { DatabaseSync } from 'node:sqlite';
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, requireThat, TaskError, validateDeployment, positive, uuid } from './task-model.mjs';

export const version = 1;
const frozen = ['schema_version', 'idempotency_index', 'execution_attempts', 'execution_results',
  'artifact_manifests', 'cleanup_intents', 'cleanup_receipts', 'state_events', 'maintenance_events', 'verdicts'];
export const ddl = `
CREATE TABLE schema_version (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1), dbId TEXT UNIQUE NOT NULL,
  schemaVersion INTEGER NOT NULL, minReader INTEGER NOT NULL, migrationId TEXT NOT NULL,
  createdAt INTEGER NOT NULL, purpose TEXT NOT NULL, deployment TEXT NOT NULL, catalogDigest TEXT NOT NULL
) STRICT;
CREATE TABLE node_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1), controllerInstanceId TEXT NOT NULL,
  controllerEpoch INTEGER NOT NULL CHECK(controllerEpoch>0), power TEXT NOT NULL,
  agentHealth TEXT NOT NULL, observedAt INTEGER, eligibility TEXT NOT NULL
    CHECK(eligibility IN ('CLOSED','READY','OCCUPIED','QUARANTINED','MAINTENANCE')),
  reason TEXT NOT NULL, version INTEGER NOT NULL
) STRICT;
CREATE TABLE jobs (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, jobId TEXT UNIQUE NOT NULL, submitterSid TEXT NOT NULL,
  platform TEXT NOT NULL, request TEXT NOT NULL, requestDigest TEXT NOT NULL, snapshot TEXT NOT NULL,
  facts TEXT NOT NULL CHECK(json_valid(facts)), phase TEXT GENERATED ALWAYS AS (json_extract(facts,'$.phase')) STORED
    NOT NULL CHECK(phase IN ('QUEUED','CLAIMED','PREPARING','RUN_INTENT','AWAIT_RESULT',
      'RESULT_STORED','CLEAN_INTENT','RECONCILING','CLOSED')),
  version INTEGER NOT NULL, createdAt INTEGER NOT NULL
) STRICT;
CREATE INDEX queued ON jobs(seq,jobId) WHERE phase='QUEUED';
CREATE TRIGGER fixed_job BEFORE UPDATE ON jobs WHEN OLD.phase='CLOSED' OR
  NEW.jobId<>OLD.jobId OR NEW.seq<>OLD.seq OR NEW.submitterSid<>OLD.submitterSid OR
  NEW.platform<>OLD.platform OR NEW.request<>OLD.request OR NEW.requestDigest<>OLD.requestDigest OR
  NEW.snapshot<>OLD.snapshot OR NEW.createdAt<>OLD.createdAt OR NEW.version<>OLD.version+1
  BEGIN SELECT RAISE(ABORT,'immutable job'); END;
CREATE TABLE idempotency_index (
  nodeId TEXT NOT NULL, submitterSid TEXT NOT NULL, idempotencyKey TEXT NOT NULL,
  jobId TEXT UNIQUE NOT NULL REFERENCES jobs(jobId), requestDigest TEXT NOT NULL,
  PRIMARY KEY(nodeId,submitterSid,idempotencyKey)
) STRICT;
CREATE TABLE execution_attempts (
  attemptId TEXT PRIMARY KEY, jobId TEXT NOT NULL UNIQUE REFERENCES jobs(jobId),
  workerClaimId TEXT UNIQUE NOT NULL, binding TEXT NOT NULL, createdAt INTEGER NOT NULL
) STRICT;
CREATE TABLE active_slot (
  slot INTEGER PRIMARY KEY CHECK(slot=1), jobId TEXT UNIQUE NOT NULL REFERENCES jobs(jobId),
  workerClaimId TEXT UNIQUE NOT NULL, controllerEpoch INTEGER NOT NULL, controllerInstanceId TEXT NOT NULL,
  attemptId TEXT UNIQUE REFERENCES execution_attempts(attemptId)
) STRICT;
CREATE TABLE execution_results (
  attemptId TEXT PRIMARY KEY REFERENCES execution_attempts(attemptId), resultDigest TEXT NOT NULL,
  body TEXT NOT NULL, createdAt INTEGER NOT NULL
) STRICT;
CREATE TABLE artifact_manifests (
  attemptId TEXT PRIMARY KEY REFERENCES execution_results(attemptId), manifestDigest TEXT NOT NULL,
  manifest TEXT NOT NULL, status TEXT NOT NULL
) STRICT;
CREATE TABLE cleanup_intents (
  cleanupOpId TEXT PRIMARY KEY, attemptId TEXT NOT NULL UNIQUE REFERENCES artifact_manifests(attemptId),
  resultDigest TEXT NOT NULL, manifestDigest TEXT NOT NULL, createdAt INTEGER NOT NULL
) STRICT;
CREATE TABLE cleanup_receipts (
  cleanupOpId TEXT PRIMARY KEY REFERENCES cleanup_intents(cleanupOpId),
  receiptId TEXT UNIQUE NOT NULL, receiptDigest TEXT NOT NULL, body TEXT NOT NULL, createdAt INTEGER NOT NULL
) STRICT;
CREATE TABLE verdicts (
  jobId TEXT PRIMARY KEY REFERENCES jobs(jobId), verdict TEXT NOT NULL CHECK(verdict IN
    ('PASSED','FAILED','TIMED_OUT','CANCELLED','INDETERMINATE')),
  reason TEXT NOT NULL, snapshot TEXT NOT NULL, createdAt INTEGER NOT NULL
) STRICT;
CREATE TABLE state_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, eventId TEXT UNIQUE NOT NULL, at INTEGER NOT NULL,
  actor TEXT NOT NULL, code TEXT NOT NULL, jobId TEXT REFERENCES jobs(jobId), attemptId TEXT,
  binding TEXT, beforeState TEXT NOT NULL, afterState TEXT NOT NULL, evidence TEXT
) STRICT;
CREATE INDEX history ON state_events(jobId,seq);
CREATE TABLE maintenance_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, operationId TEXT UNIQUE NOT NULL,
  at INTEGER NOT NULL, actor TEXT NOT NULL, scope TEXT NOT NULL, evidence TEXT NOT NULL,
  beforeState TEXT NOT NULL, afterState TEXT NOT NULL
) STRICT;
` + frozen.flatMap(table => ['UPDATE', 'DELETE'].map(op =>
  `CREATE TRIGGER freeze_${table}_${op} BEFORE ${op} ON ${table}
   BEGIN SELECT RAISE(ABORT,'immutable evidence'); END;`
)).join('\n');

export function catalog(db) {
  return digest(db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY type,name').all());
}
export function location(root, deployment) {
  validateDeployment(deployment);
  requireThat(path.isAbsolute(root) && path.resolve(root) === realpathSync(root), 'INVALID_ROOT');
  return path.join(root, deployment.platform, 'state', 'jobs.sqlite');
}
export function storageError(e) {
  if (e instanceof TaskError) return e;
  const code = e.code === 'ENOENT' ? 'DB_MISSING' :
    [5, 6].includes(e.errcode & 255) ? 'DB_BUSY' : 'DB_UNAVAILABLE';
  return new TaskError(code, 'STORAGE', e);
}
export function openExisting({root, deployment, dbId, checkpoint, purpose = 'B1_ISOLATED', expectedCatalog, probeId, currentOnly = false}) {
  let db;
  try {
    const file = location(root, deployment);
    const st = lstatSync(file);
    requireThat(st.isFile() && st.nlink === 1 && st.size > 0 && realpathSync(file) === file,
      'DB_FILE', 'STORAGE');
    db = new DatabaseSync(pathToFileURL(file).href + '?mode=rw', {timeout: 5000});
    db.exec('PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF; BEGIN');
    const get = sql => db.prepare(sql).get();
    requireThat(get('PRAGMA journal_mode').journal_mode === 'delete' &&
      get('PRAGMA integrity_check').integrity_check === 'ok' && !get('PRAGMA foreign_key_check'),
      'DB_INTEGRITY', 'STORAGE');
    const m = get('SELECT * FROM schema_version WHERE singleton=1');
    requireThat(m?.schemaVersion === version && m.minReader === version && m.migrationId === digest(ddl) &&
      m.catalogDigest === catalog(db) && get('PRAGMA user_version').user_version === version,
      'DB_SCHEMA', 'STORAGE');
    requireThat(['B1_ISOLATED','A2_SERVICE','E1_LINUX','WINDOWS_DEV'].includes(purpose) && m.purpose === purpose &&
      (purpose === 'B1_ISOLATED' || m.catalogDigest === expectedCatalog) && uuid(dbId) && m.dbId === dbId &&
      digest(JSON.parse(m.deployment)) === digest(deployment), 'DB_IDENTITY', 'STORAGE');
    const node = get('SELECT * FROM node_state WHERE singleton=1');
    requireThat(checkpoint?.dbId === dbId && positive(checkpoint.seq) && uuid(checkpoint.eventId) &&
      positive(checkpoint.controllerEpoch) && node?.controllerEpoch >= checkpoint.controllerEpoch &&
      db.prepare('SELECT eventId FROM state_events WHERE seq=?').get(checkpoint.seq)?.eventId === checkpoint.eventId,
      'ROLLBACK_SUSPECTED', 'STORAGE');
    // Integrity_check validates pages, not whether a busy job still has its original slot.
    // A closed job can still own the slot. Keep that row in the operational checks.
    const liveRows = currentOnly && purpose==='E1_LINUX'
      ? "(SELECT * FROM jobs WHERE phase<>'CLOSED' OR jobId IN (SELECT jobId FROM active_slot))" : 'jobs';
    const inconsistent = get(`
      SELECT j.jobId FROM ${liveRows} j
      LEFT JOIN active_slot s ON j.jobId=s.jobId
      LEFT JOIN execution_attempts a ON j.jobId=a.jobId
      LEFT JOIN verdicts v ON j.jobId=v.jobId
      WHERE (j.phase='CLOSED')<>(v.jobId IS NOT NULL)
        OR (j.phase NOT IN ('QUEUED','CLOSED') AND s.slot IS NULL)
        OR (s.slot IS NOT NULL AND (j.phase='QUEUED'
          OR s.workerClaimId IS NOT json_extract(j.facts,'$.workerClaimId')
          OR s.attemptId IS NOT a.attemptId))
        OR a.attemptId IS NOT json_extract(j.facts,'$.attemptId')
        OR (v.jobId IS NOT NULL AND v.verdict IS NOT json_extract(j.facts,'$.verdict'))
      LIMIT 1`);
    if(purpose==='E1_LINUX'){
      const probe=get('SELECT eventId,code,actor FROM state_events WHERE seq=1');
      requireThat(deployment.platform==='linux' && probe?.eventId===probeId && probe.code==='SERVICE_INITIALIZED' &&
        probe.actor==='INSTALLER','DB_STATE','STORAGE');
    }
    if (purpose === 'WINDOWS_DEV') {
      const probe=get('SELECT eventId,code,actor FROM state_events WHERE seq=1');
      requireThat(deployment.platform==='windows' && probe?.eventId===probeId &&
        probe.code==='SERVICE_INITIALIZED' && probe.actor==='INSTALLER','DB_STATE','STORAGE');
    }
    if (purpose === 'A2_SERVICE') {
      const probe = get('SELECT eventId,code,actor FROM state_events WHERE seq=1');
      requireThat(probe?.eventId === probeId && probe.code === 'SERVICE_INITIALIZED' &&
        probe.actor === 'INSTALLER' && !get('SELECT 1 FROM jobs LIMIT 1') &&
        !get("SELECT 1 FROM state_events WHERE seq>1 AND code<>'EPOCH_CHANGED' LIMIT 1"),
        'DB_STATE','STORAGE');
    }
    const occupied = !!get('SELECT slot FROM active_slot');
    requireThat(!inconsistent && (occupied ? ['OCCUPIED','QUARANTINED'].includes(node.eligibility) :
      node.eligibility !== 'OCCUPIED'), 'DB_STATE', 'STORAGE');
    db.exec('COMMIT');
    return db;
  } catch (e) {
    db?.close();
    throw storageError(e);
  }
}
