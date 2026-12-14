// Linux maintenance only. Callers hold the fixed VM's protected delegation.
import {createHash,createPublicKey,verify} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {lstatSync,realpathSync} from 'node:fs';
import {canonical,digest,positive,requireThat as need,shape,uuid} from './task-model.mjs';
import {Authority,seal} from './service-storage.mjs';
import {TaskStore} from './task-store.mjs';

export const stages=['FENCED','OLD_ISOLATED','TARGET_BOUND','RETIRED','ARCHIVED','READY_CLOSED'];
const sha=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const diskId=s=>typeof s==='string'&&/^[0-9A-F]{8}-[0-9A-F]{16}$/.test(s);
const sid=s=>typeof s==='string'&&/^S-1-5-21-(?:\d+-){3}\d+$/.test(s);
const anchorFiles=['session.head','writer.json','store.id','decisions.sqlite','shadow','gshadow',
  'binding.json','dev-permit.json','tools.json','task-admission.json'];
const leaf=s=>typeof s==='string'&&(anchorFiles.includes(s)||
  /^(spent|task-revoked)-[0-9a-f-]{36}$/.test(s)&&uuid(s.slice(s.length-36)));

export function validateRecoveryPlan(plan,approval,now=Date.now(),active=true){
  shape(plan,['operationId','operatorSid','vmId','dbId','storeId','expected','expires','oldFile','oldDisk','baseline',
    'policy','security','proof']);
  const p=plan.proof;
  shape(p,['jobId','attemptId','claim','bindingDigest','oldBoot','pendingHash','transfer']);
  shape(p.transfer,['uploadId','sid','session','boot','intentDigest','metadataDigest']);
  shape(plan.security,['keyPin','anchorDigest','oldWriter','high','chain','taskKey','maintenanceKey']);
  shape(plan.security.oldWriter,['controllerEpoch','controllerInstanceId']);
  shape(plan.expected,['dbId','controllerEpoch','seq','eventId']);
  need(sha(approval)&&digest(plan)===approval&&[plan.operationId,plan.vmId,plan.dbId,plan.storeId,plan.expected.eventId,
    p.jobId,p.attemptId,p.claim,p.oldBoot,p.transfer.uploadId,p.transfer.session,
    plan.security.oldWriter.controllerInstanceId].every(uuid)&&sid(plan.operatorSid)&&sid(p.transfer.sid)&&
    diskId(plan.oldFile)&&plan.expected.dbId===plan.dbId&&positive(plan.expected.controllerEpoch)&&positive(plan.expected.seq)&&
    positive(plan.security.high)&&plan.security.oldWriter.controllerEpoch===plan.expected.controllerEpoch&&
    p.transfer.boot===p.oldBoot&&[plan.oldDisk,plan.baseline,plan.policy,plan.security.keyPin,plan.security.anchorDigest,
      plan.security.chain,plan.security.taskKey,plan.security.maintenanceKey,p.bindingDigest,p.pendingHash,
      p.transfer.intentDigest,p.transfer.metadataDigest].every(sha)&&Number.isSafeInteger(plan.expires)&&
    (!active||now<plan.expires&&plan.expires<=now+3600000),'RECOVERY_APPROVAL','AUTH');
}

// Trust the key pinned in the owner-approved plan, never a key from the old child.
// The signed export attests exact security material, independent of its transport.
function verifyEnvelope(plan,envelope){
  shape(envelope,['publicKey','signature','body']);
  const {body}=envelope;
  const key=Buffer.from(envelope.publicKey,'base64'),signature=Buffer.from(envelope.signature,'base64');
  need(key.length<=256&&signature.length===64&&createHash('sha256').update(key).digest('hex')===plan.security.keyPin,
    'RECOVERY_ANCHOR','AUTH');
  const pk=createPublicKey({key,format:'der',type:'spki'});
  need(pk.asymmetricKeyType==='ed25519'&&verify(null,Buffer.from(canonical(body)),pk,signature),'RECOVERY_ANCHOR','AUTH');
  return body;
}

export function verifyRecoveryAnchor(plan,envelope){
  const body=verifyEnvelope(plan,envelope);
  need(digest(body)===plan.security.anchorDigest,'RECOVERY_ANCHOR','AUTH');
  shape(body,['vmId','dbId','storeId','writer','boot','high','chain','policy','files']);
  const {files}=body;
  need(body.vmId===plan.vmId&&body.dbId===plan.dbId&&body.storeId===plan.storeId&&body.boot===plan.proof.oldBoot&&
    body.high===plan.security.high&&body.chain===plan.security.chain&&body.policy===plan.policy&&
    digest(body.writer)===digest(plan.security.oldWriter)&&
    files&&Object.getPrototypeOf(files)===Object.prototype&&Object.keys(files).length<=4096&&
    Object.entries(files).every(([name,hash])=>leaf(name)&&sha(hash))&&
    anchorFiles.every(name=>Object.hasOwn(files,name)),'RECOVERY_SECURITY','AUTH');
  return body;
}
export function verifyRecoveryReady(plan,approval,archive,envelope,now=Date.now()){
  const b=verifyEnvelope(plan,envelope);
  shape(b,['operationId','approval','archivedDigest','observedAt','facts']);
  need(b.operationId===plan.operationId&&b.approval===approval&&archive&&b.archivedDigest===digest(archive)&&
    Number.isSafeInteger(b.observedAt)&&b.observedAt<=now&&now-b.observedAt<=60000,'RECOVERY_READY','AUTH');
  return b.facts;
}
export function verifyRecoveryTarget(plan,approval,isolated,envelope,facts){
  const b=verifyEnvelope(plan,envelope);
  shape(b,['operationId','approval','isolatedDigest','facts']);
  need(b.operationId===plan.operationId&&b.approval===approval&&isolated&&
    b.isolatedDigest===digest(isolated)&&digest(b.facts)===digest(facts),'RECOVERY_BINDING','AUTH');
}

export function recoveryReservation(file, operationId){
  const db=new DatabaseSync(file,{readOnly:true,timeout:0});
  try{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='linux_recovery_reservation'").get())return null;
    return db.prepare('SELECT approval,epoch,writer,released FROM linux_recovery_reservation WHERE operationId=?').get(operationId)??null;
  }finally{db.close();}
}

// One SQLite record per protected operation. To repeat an acknowledgement, first
// reobserve the actual resources under the lease and present the same receipt.
export class RecoveryJournal{
  static observe(file,plan,approval,anchor){
    validateRecoveryPlan(plan,approval,Date.now(),false);
    verifyRecoveryAnchor(plan,anchor);
    const st=lstatSync(file,{throwIfNoEntry:false});
    if(!st)return {};
    need(st.isFile()&&st.nlink===1&&realpathSync(file)===file,'RECOVERY_JOURNAL','STORAGE');
    const db=new DatabaseSync(file,{readOnly:true,timeout:0});
    try{
      const op=db.prepare('SELECT id,approval FROM operation WHERE k=1').get();
      need(op?.id===plan.operationId&&op.approval===approval,'RECOVERY_CONFLICT','AUTH');
      return Object.fromEntries(db.prepare('SELECT name,facts FROM stage ORDER BY n').all().map(r=>[r.name,JSON.parse(r.facts)]));
    }finally{db.close();}
  }
  constructor(file,plan,approval,anchor,now=Date.now()){
    validateRecoveryPlan(plan,approval,now);
    verifyRecoveryAnchor(plan,anchor);
    const st=lstatSync(file,{throwIfNoEntry:false});
    need(st ? st.isFile()&&st.nlink===1&&realpathSync(file)===file : true,'RECOVERY_JOURNAL','STORAGE');
    const db=this.db=new DatabaseSync(file,{timeout:0});
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE');
      need(db.prepare('PRAGMA quick_check').get().quick_check==='ok','RECOVERY_JOURNAL','STORAGE');
      db.exec(`CREATE TABLE IF NOT EXISTS operation(k INTEGER PRIMARY KEY CHECK(k=1), id TEXT NOT NULL, approval TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS stage(n INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, facts TEXT NOT NULL) STRICT;`);
      const old=db.prepare('SELECT id,approval FROM operation WHERE k=1').get();
      if(old)need(old.id===plan.operationId&&old.approval===approval,'RECOVERY_CONFLICT','AUTH');
      else db.prepare('INSERT INTO operation VALUES(1,?,?)').run(plan.operationId,approval);
      db.exec('COMMIT');
    }catch(e){db.close();throw e;}
    this.plan=plan;
  }
  close(){this.db.close();}
  read(stage){
    const row=this.db.prepare('SELECT facts FROM stage WHERE name=?').get(stage);
    return row?JSON.parse(row.facts):null;
  }
  record(stage,facts){
    need(Date.now()<this.plan.expires,'RECOVERY_APPROVAL','AUTH');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const prior=this.read(stage);
      if(prior)need(digest(prior)===digest(facts),'RECOVERY_CONFLICT','AUTH');
      else{
        const n=this.db.prepare('SELECT count(*) n FROM stage').get().n;
        need(stage===stages[n],'RECOVERY_ORDER','STATE');
        this.#verify(stage,facts);
        this.db.prepare('INSERT INTO stage VALUES(?,?,?)').run(n,stage,canonical(facts));
      }
      this.db.exec('COMMIT');
      return prior??facts;
    }catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}
  }
  #verify(stage,f){
    const p=this.plan;
    const target=this.read('TARGET_BOUND');
    switch(stage){
    case 'FENCED':
      need(f.vmId===p.vmId&&f.off===true&&f.workers===0&&f.controller==='DISABLED'&&f.adapter==='DISABLED'&&
        f.powerPending===false&&f.exclusive===true&&f.admission===false,'RECOVERY_FENCE','AUTH');
      return;
    case 'OLD_ISOLATED':
      need(f.file===p.oldFile&&f.disk===p.oldDisk&&f.parent===p.baseline&&
        f.references===0&&f.detached===true&&f.retained===true,'RECOVERY_OLD_DISK','AUTH');
      return;
    case 'TARGET_BOUND':
      need(diskId(f.file)&&f.file!==p.oldFile&&f.vmId===p.vmId&&f.parent===p.baseline&&f.depth===1&&f.acl===true&&
        f.slot==='SCSI0:0'&&sha(f.image)&&sha(f.pair)&&sha(f.binding)&&f.high===p.security.high&&f.chain===p.security.chain&&
        f.floorEpoch===p.expected.controllerEpoch+1&&sha(f.taskKey)&&sha(f.maintenanceKey)&&
        ![p.security.taskKey,p.security.maintenanceKey].includes(f.taskKey)&&
        ![p.security.taskKey,p.security.maintenanceKey].includes(f.maintenanceKey)&&f.taskKey!==f.maintenanceKey,
        'RECOVERY_TARGET','AUTH');
      return;
    case 'RETIRED':
      need(uuid(f.eventId)&&f.epoch===target.floorEpoch&&sha(f.proofDigest)&&f.high===p.security.high&&
        f.slot===null&&f.admission===false,'RECOVERY_RETIREMENT','AUTH');
      return;
    case 'ARCHIVED':
      need(f.pendingHash===p.proof.pendingHash&&f.transferDigest===p.proof.transfer.intentDigest&&
        f.file===target.file&&f.pair===target.pair&&f.taskKey===target.taskKey&&f.maintenanceKey===target.maintenanceKey,
        'RECOVERY_ARCHIVE','AUTH');
      return;
    case 'READY_CLOSED':
      need(f.vmId===p.vmId&&f.file===target.file&&f.pair===target.pair&&f.storeId===p.storeId&&
        uuid(f.boot)&&f.boot!==p.proof.oldBoot&&f.boot===f.challenge&&uuid(f.agentInstanceId)&&
        uuid(f.writer)&&f.writer!==p.security.oldWriter.controllerInstanceId&&positive(f.epoch)&&f.epoch>target.floorEpoch&&
        f.high===p.security.high&&f.chain===p.security.chain&&f.taskKey===target.taskKey&&f.maintenanceKey===target.maintenanceKey&&
        f.oldCredentialRejected===true&&f.oldWriterRejected===true&&f.spentRejected===true&&
        f.revokedRejected===true&&f.expiredRejected===true&&f.r1Authenticated===true&&
        f.adapterAuthenticated===true&&f.guestAuthenticated===true&&f.admission===false&&f.dispatchable===false,
        'RECOVERY_READY','AUTH');
    }
  }
}

// Reuse the existing DR_RESET transaction. A reservation and writer survive a crash
// before/after the TaskStore commit. No ordinary Authority construction can cross it.
export function withRecoveryWriter(config,anchor,root,plan,approval,fn){
  need(config.dbId===plan.dbId&&config.deployment.vmId===plan.vmId,'RECOVERY_TARGET','AUTH');
  const {operationId,expected}=plan;
  const journal=new Authority(config,anchor,{operationId,approval,expected});
  let store;
  try{
    const high=journal.db.prepare('SELECT instance,high FROM guest_head WHERE k=1').get();
    need(high?.instance===plan.storeId&&high.high===plan.security.high,'RECOVERY_HIGH','AUTH');
    let permit=null;
    store=new TaskStore({...config,root,journal,owner:journal.owner,checkpoint:journal.checkpoint,currentOnly:true},
      x=>x===permit?plan.operatorSid:null,(x,action)=>x===permit&&action==='DR_RESET'?permit:null);
    return fn({store,journal,use(proof){
      const proofDigest=digest(proof);
      permit=Object.freeze({action:'DR_RESET',dbId:plan.dbId,writer:journal.owner,operationId,
        expires:Math.min(plan.expires,Date.now()+900000),proof,proofDigest,approvedDigest:proofDigest});
      return permit;
    }});
  }finally{store?.close();journal.close();}
}

export function commitRecovery(state,context){
  const {plan:p}=state,target=state.read('TARGET_BOUND'),{store,journal,use}=context;
  need(target&&!state.read('ARCHIVED'),'RECOVERY_ORDER','STATE');
  need(journal.owner.controllerEpoch===target.floorEpoch,'RECOVERY_WRITER','AUTH');
  const proof={...p.proof,operationId:p.operationId,vmId:p.vmId,dbId:p.dbId,storeId:p.storeId,
    offline:true,isolated:true,floorEpoch:target.floorEpoch,high:target.high,chain:target.chain,
    image:target.image,baseline:p.baseline,policy:p.policy};
  const permit=use(proof);
  const before=store.inspect();
  const had=store.get(permit,p.proof.jobId).reset;
  if(!had){
    need(before.slot?.attemptId===p.proof.attemptId&&!before.queued.length&&before.active.verdict==='INDETERMINATE',
      'RECOVERY_HELD','STATE');
    if(before.node.controllerEpoch===p.expected.controllerEpoch){
      need(seal(journal.config,before.checkpoint)===seal(journal.config,p.expected),'RECOVERY_CHECKPOINT','STATE');
      need(store.takeover(true)==='MAINTENANCE_REQUIRED','RECOVERY_HELD','STATE');
    }else need(before.node.controllerEpoch===journal.owner.controllerEpoch&&
      before.node.controllerInstanceId===journal.owner.controllerInstanceId,'RECOVERY_WRITER','STATE');
    store.retireReset(permit);
  }else need(digest(had)===digest(proof)&&!before.slot,'RECOVERY_CONFLICT','STATE');
  const final=store.inspect();
  need(!final.slot&&final.node.eligibility==='CLOSED'&&final.node.reason==='RESET_RECHECK','RECOVERY_RETIREMENT','STATE');
  const checkpoint=state.read('RETIRED');
  const facts=checkpoint??{eventId:final.checkpoint.eventId,epoch:journal.owner.controllerEpoch,
    proofDigest:digest(proof),high:target.high,slot:null,admission:false};
  need(facts.proofDigest===digest(proof),'RECOVERY_CONFLICT','STATE');
  state.record('RETIRED',facts);
  return {facts,permit};
}
