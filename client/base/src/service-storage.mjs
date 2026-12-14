import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, positive, requireThat, shape, uuid, validateDeployment } from './task-model.mjs';
import { location, storageError } from './task-schema.mjs';
import { TaskStore } from './task-store.mjs';
import { checkRole } from './service-config.mjs';

export const purpose = 'A2_SERVICE';
export function files(root, role) {
  checkRole(role);
  const node = path.join(root, role);
  return {config:path.join(node,'config','service.json'), anchor:path.join(node,'state','authority.sqlite')};
}
export function seal(config, head) {
  const {dbId, controllerEpoch, seq, eventId} = head;
  requireThat(dbId === config.dbId && positive(controllerEpoch) && positive(seq) && uuid(eventId),
    'INVALID_HEAD','STORAGE');
  const data = {dbId, controllerEpoch, seq, eventId};
  return JSON.stringify({data,checksum:digest({config,data})});
}
function regular(file) {
  const stat = lstatSync(file);
  requireThat(stat.isFile() && stat.nlink === 1 && stat.size > 0 && realpathSync(file) === file,
    'INVALID_SERVICE_FILE','STORAGE');
}
function verify(ok,code='CHECKPOINT_DIVERGED') { requireThat(ok,code,'STORAGE'); }
const liveJournal = config => config.purpose==='E1_LINUX'||config.purpose==='WINDOWS_DEV';
const recoveryTable = 'linux_recovery_reservation';

// Exclusive SQLite lock is released by the OS on process death. No session ticket on disk.
export class Authority {
  constructor(config,file,reservation=null) {
    this.config = config;
    regular(file);
    const db = this.db = new DatabaseSync(pathToFileURL(file).href+'?mode=rw',{timeout:0});
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE');
      verify(db.prepare('PRAGMA journal_mode').get().journal_mode === 'delete' &&
        db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok','AUTHORITY_INTEGRITY');
      const row = this.row();
      const head = this.checkpoint = JSON.parse(row.stable).data;
      verify(seal(config,head) === row.stable && positive(row.epoch) && row.epoch >= head.controllerEpoch);
      if (row.pending !== null) {
        const pending = JSON.parse(row.pending).data;
        verify(seal(config,pending) === row.pending && (liveJournal(config) ? pending.seq>head.seq && pending.seq<=head.seq+3 && pending.controllerEpoch>=head.controllerEpoch :
            pending.seq===head.seq+1 && pending.controllerEpoch>head.controllerEpoch) && pending.controllerEpoch <= row.epoch);
      }
      const recoveryExists=config.purpose==='E1_LINUX'&&db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(recoveryTable);
      if(reservation){
        this.owner=this.#reserveRecovery(row,reservation);
      }else{
        verify(!recoveryExists||!db.prepare(`SELECT 1 FROM ${recoveryTable} WHERE released=0`).get(),'RECOVERY_RESERVED');
        const epoch = row.epoch + 1;
        verify(positive(epoch),'EPOCH_LIMIT');
        this.owner = {controllerEpoch:epoch,controllerInstanceId:randomUUID()};
        this.update('UPDATE authority SET epoch=? WHERE k=1 AND epoch=?',epoch,row.epoch);
      }
      db.exec('COMMIT');
    } catch (error) { db.close(); throw error; }
  }
  #reserveRecovery(row,request){
    const {operationId,approval,expected}=request;
    verify(this.config.purpose==='E1_LINUX'&&uuid(operationId)&&/^[a-f0-9]{64}$/.test(approval)&&
      expected?.dbId===this.config.dbId,'RECOVERY_RESERVATION');
    const db=this.db;
    db.exec(`CREATE TABLE IF NOT EXISTS ${recoveryTable} (operationId TEXT PRIMARY KEY,approval TEXT NOT NULL,
      origin TEXT NOT NULL,epoch INTEGER UNIQUE NOT NULL,writer TEXT NOT NULL,
      released INTEGER NOT NULL CHECK(released IN (0,1))) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS linux_recovery_one_active ON ${recoveryTable}(released) WHERE released=0;`);
    const previous=db.prepare(`SELECT * FROM ${recoveryTable} WHERE operationId=?`).get(operationId);
    const origin=seal(this.config,expected);
    if(previous){
      verify(!previous.released&&previous.epoch===row.epoch&&previous.approval===approval&&previous.origin===origin&&
        uuid(previous.writer),'RECOVERY_CONFLICT');
      return {controllerEpoch:previous.epoch,controllerInstanceId:previous.writer};
    }
    verify(!db.prepare(`SELECT 1 FROM ${recoveryTable} WHERE released=0`).get()&&row.stable===origin&&
      row.pending===null&&row.epoch===expected.controllerEpoch,'RECOVERY_CONFLICT');
    const epoch=row.epoch+1,writer=randomUUID();
    verify(positive(epoch),'EPOCH_LIMIT');
    this.update(`INSERT INTO ${recoveryTable} VALUES(?,?,?,?,?,0)`,operationId,approval,origin,epoch,writer);
    this.update('UPDATE authority SET epoch=? WHERE k=1 AND epoch=?',epoch,row.epoch);
    return {controllerEpoch:epoch,controllerInstanceId:writer};
  }
  releaseRecovery(operationId,approval){
    verify(this.config.purpose==='E1_LINUX'&&this.row().pending===null,'RECOVERY_CONFLICT');
    this.update(`UPDATE ${recoveryTable} SET released=1 WHERE operationId=? AND approval=? AND epoch=? AND writer=? AND released=0`,
      operationId,approval,this.owner.controllerEpoch,this.owner.controllerInstanceId);
  }
  row() { return this.db.prepare('SELECT * FROM authority WHERE k=1').get(); }
  update(sql,...values) { verify(this.db.prepare(sql).run(...values).changes === 1); }
  reconcile(head) {
    const row = this.row();
    const encoded = seal(this.config,head);
    verify(encoded === row.stable || encoded === row.pending,'UNEXPLAINED_DB_HEAD');
    this.update('UPDATE authority SET stable=?,pending=NULL WHERE k=1 AND epoch=?',
      encoded,this.owner.controllerEpoch);
    this.stable = encoded;
  }
  prepare(head,code) {
    const stable = JSON.parse(this.stable).data;
    if(liveJournal(this.config)){
      if(head.seq===stable.seq && seal(this.config,head)===this.stable)return null;
      verify(head.seq>stable.seq && head.seq<=stable.seq+3 && head.controllerEpoch===this.owner.controllerEpoch &&
        head.controllerEpoch>=stable.controllerEpoch,'STALE_WRITE');
    }else verify(code === 'EPOCH_CHANGED' && head.seq === stable.seq+1 &&
      head.controllerEpoch === this.owner.controllerEpoch,'SERVICE_MUTATION_DISABLED');
    const next = seal(this.config,head);
    this.update('UPDATE authority SET pending=? WHERE k=1 AND epoch=? AND stable=? AND pending IS NULL',
      next,this.owner.controllerEpoch,this.stable);
    return next;
  }
  publish(next) {
    if(next===null && liveJournal(this.config))return;
    this.update('UPDATE authority SET stable=?,pending=NULL WHERE k=1 AND pending=? AND epoch=?',
      next,next,this.owner.controllerEpoch);
    this.stable = next;
  }
  close() { this.db.close(); }
}

export function openService(root,role) {
  let journal, store;
  try {
    const {config:file,anchor} = files(root,role);
    regular(file);
    const config = JSON.parse(readFileSync(file,'utf8'));
    shape(config,['purpose','deployment','dbId','expectedCatalog','probeId']);
    validateDeployment(config.deployment);
    verify(config.purpose === purpose && config.deployment.platform === role &&
      uuid(config.dbId) && uuid(config.probeId),'DB_IDENTITY');
    const jobs = location(root,config.deployment);
    regular(jobs);
    journal = new Authority(config,anchor);
    store = new TaskStore({...config,root,journal,owner:journal.owner,checkpoint:journal.checkpoint},()=>null);
    const before = store.inspect();
    verify(!before.slot && !before.queued.length && before.node.eligibility === 'CLOSED' &&
      before.node.power === 'UNKNOWN' && before.node.agentHealth === 'UNKNOWN','DB_STATE');
    verify(store.takeover() === 'RECHECK','TAKEOVER_FAILED');
    return {
      instanceId:journal.owner.controllerInstanceId,
      status() {
        const {node,checkpoint} = store.inspect();
        verify(node.controllerInstanceId === journal.owner.controllerInstanceId &&
          node.controllerEpoch === journal.owner.controllerEpoch && node.eligibility === 'CLOSED' &&
          seal(config,checkpoint) === journal.stable,'STALE_SERVICE');
        return {state:'STORAGE_READY',dispatchable:false,controllerEpoch:node.controllerEpoch,
          eventSeq:checkpoint.seq,probeId:config.probeId,dbId:config.dbId};
      },
      close() { try { store.close(); } finally { journal.close(); } }
    };
  } catch (error) {
    try { store?.close(); } finally { journal?.close(); }
    throw storageError(error);
  }
}
