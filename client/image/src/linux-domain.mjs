import {createHash, createPublicKey, verify} from 'node:crypto';
import {lstatSync, realpathSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {canonical, digest, positive, requireThat as need, shape, uuid} from './task-model.mjs';
import {storeId as originalStore, deploymentId as originalDeployment, target} from './e-profile.mjs';

const stages=['FENCED','OLD_ISOLATED','NEW_DOMAIN_STAGED','DOMAIN_SWITCH_COMMITTED','ARCHIVED','READY_CLOSED','OPEN'];
const phases=Object.freeze({
  Fence:[null], Isolate:['FENCED'], Prepare:['OLD_ISOLATED'], Stage:['OLD_ISOLATED'], Commit:['NEW_DOMAIN_STAGED'],
  Archive:['DOMAIN_SWITCH_COMMITTED'], StartClosed:['ARCHIVED'], ProbeMaintenance:['ARCHIVED'], ReadyClosed:['ARCHIVED'], Open:['READY_CLOSED','OPEN'],
});
const completes=['Fence','Isolate','Stage','Commit','Archive','ReadyClosed','Open'];
const sid=s=>typeof s==='string'&&/^S-1-5-21-(?:\d+-){3}\d+$/.test(s);
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
export const diskId=s=>typeof s==='string'&&/^[A-F0-9]{8}-[A-F0-9]{16}$/.test(s);
const until=(end,now,max)=>Number.isSafeInteger(end)&&end>now&&end<=now+max;
const safe=(v,code)=>need(v,code,'AUTH');

export function domainPlan(p,planDigest){
  shape(p,['operationId','operatorSid','vmId','dbId','expected','old','next','parent','release','keyPin','proof']);
  shape(p.expected,['dbId','controllerEpoch','seq','eventId']);
  shape(p.old,['storeId','deploymentId','high','file','image','permitId','revision','permitHash','taskKey','maintenanceKey']);
  shape(p.next,['storeId','deploymentId','policyId','high','permitId','revision','permitHash','taskKey','maintenanceKey','tools','adminHash']);
  shape(p.proof,['jobId','attemptId','claim','bindingDigest','oldBoot','pendingHash','transfer']);
  shape(p.proof.transfer,['uploadId','sid','session','boot','intentDigest','metadataDigest']);
  const {old,next,proof}=p;
  safe(hex(planDigest)&&digest(p)===planDigest&&p.vmId===target.vmId&&p.expected.dbId===p.dbId&&
    [p.operationId,p.dbId,p.expected.eventId,old.permitId,next.permitId,next.storeId,next.deploymentId,next.policyId,
      proof.jobId,proof.attemptId,proof.claim,proof.oldBoot,proof.transfer.uploadId,proof.transfer.session].every(uuid)&&
    sid(p.operatorSid)&&sid(proof.transfer.sid)&&proof.oldBoot===proof.transfer.boot&&
    [p.expected.seq,p.expected.controllerEpoch,old.high,next.high,old.revision,next.revision].every(positive)&&
    diskId(old.file)&&old.storeId===originalStore&&old.deploymentId===originalDeployment&&
    next.storeId!==old.storeId&&next.deploymentId!==old.deploymentId&&next.permitId!==old.permitId&&
    next.high>=old.high&&next.revision>old.revision&&new Set([old.taskKey,old.maintenanceKey,next.taskKey,next.maintenanceKey]).size===4&&
    [p.parent,p.release,p.keyPin,old.image,old.permitHash,old.taskKey,old.maintenanceKey,next.permitHash,next.taskKey,
      next.maintenanceKey,next.tools,next.adminHash,proof.bindingDigest,proof.pendingHash,proof.transfer.intentDigest,
      proof.transfer.metadataDigest].every(hex),'DOMAIN_PLAN');
  return p;
}

export function signedDomain(p,envelope){
  shape(envelope,['publicKey','signature','body']);
  const key=Buffer.from(envelope.publicKey,'base64'),sig=Buffer.from(envelope.signature,'base64');
  safe(key.length===44&&sig.length===64&&createHash('sha256').update(key).digest('hex')===p.keyPin,'DOMAIN_SIGNATURE');
  const publicKey=createPublicKey({key,format:'der',type:'spki'});
  safe(publicKey.asymmetricKeyType==='ed25519'&&verify(null,Buffer.from(canonical(envelope.body)),publicKey,sig),'DOMAIN_SIGNATURE');
  return envelope.body;
}

export function matchDomain(p,body,approve,current,now){
  shape(body,['operationId','planDigest','action','phaseDigest','sequence','issued','expires','facts']);
  safe(body.operationId===p.operationId&&body.planDigest===approve&&body.phaseDigest===digest(current)&&
    Object.hasOwn(phases,body.action)&&phases[body.action].includes(current?.stage??null)&&positive(body.sequence)&&
    positive(body.issued)&&body.issued<=now&&until(body.expires,now,3600000)&&body.expires-body.issued<=3600000,'DOMAIN_AUTHORITY');
  return body;
}

function regular(file){
  const s=lstatSync(file,{throwIfNoEntry:false});
  safe(!s||s.isFile()&&s.nlink===1&&realpathSync(file)===file,'DOMAIN_FILE');
  return !!s;
}

export class DomainJournal{
  static observe(file,p,approval){
    if(!regular(file))return {current:null,stages:{},sequence:0};
    const db=new DatabaseSync(file,{readOnly:true,timeout:0});
    try{return this.snapshot(db,p,approval);}finally{db.close();}
  }
  static snapshot(db,p,approval){
    const row=db.prepare('SELECT * FROM operation').get();
    safe(row?.operationId===p.operationId&&row.approval===approval,'DOMAIN_CONFLICT');
    const history=db.prepare('SELECT stage,facts FROM receipt ORDER BY n').all().map(({stage,facts})=>({stage,facts:JSON.parse(facts)}));
    return {current:history.at(-1)??null,stages:Object.fromEntries(history.map(r=>[r.stage,r.facts])),
      sequence:row.sequence,ticket:row.ticket};
  }
  constructor(file,p,approval){
    this.p=domainPlan(p,approval);this.approval=approval;
    regular(file);
    const db=this.db=new DatabaseSync(file,{timeout:0});
    try{
      db.exec(`PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS operation(operationId TEXT PRIMARY KEY,approval TEXT NOT NULL,sequence INTEGER NOT NULL,ticket TEXT) STRICT;
        CREATE TABLE IF NOT EXISTS receipt(n INTEGER PRIMARY KEY,stage TEXT UNIQUE NOT NULL,facts TEXT NOT NULL) STRICT;`);
      if(!db.prepare('SELECT 1 FROM operation').get())db.prepare('INSERT INTO operation VALUES(?,?,0,NULL)').run(p.operationId,approval);
      this.snapshot();db.exec('COMMIT');
    }catch(e){db.close();throw e;}
  }
  close(){this.db.close();}
  snapshot(){return DomainJournal.snapshot(this.db,this.p,this.approval);}
  transaction(fn){
    this.db.exec('BEGIN IMMEDIATE');
    try{const r=fn();this.db.exec('COMMIT');return r;}
    catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}
  }
  authorize(envelope,action,now=Date.now()){
    const signed=signedDomain(this.p,envelope);
    return this.transaction(()=>{
      const snap=this.snapshot(), t=matchDomain(this.p,signed,this.approval,snap.current,now);
      const stamp=digest(t);
      safe(t.action===action&&(t.sequence>snap.sequence||t.sequence===snap.sequence&&snap.ticket===stamp),'DOMAIN_REPLAY');
      if(t.sequence>snap.sequence)this.db.prepare('UPDATE operation SET sequence=?,ticket=?').run(t.sequence,stamp);
      return t;
    });
  }
  record(stage,facts,ticket){
    return this.transaction(()=>{
      const s=this.snapshot();
      // Completing an already authorized system call may be observed after expiry.
      // Receipt progression still requires the same registered ticket and phase.
      safe(s.ticket===digest(ticket)&&ticket.phaseDigest===digest(s.current)&&
        stages[Object.keys(s.stages).length]===stage&&completes[stages.indexOf(stage)]===ticket.action,
        'DOMAIN_STAGE');
      this.db.prepare('INSERT INTO receipt VALUES(?,?,?)').run(Object.keys(s.stages).length,stage,canonical(facts));
      return facts;
    });
  }
}

export function validateRegistration(reg,cfg){
  shape(reg,['operationId','planDigest','dbId','vmId','oldStoreId','oldHigh','storeId','deploymentId','initialHigh','chain',
    'floorEpoch','oldBoot','permitId','permitHash','revision','tools','taskKey','maintenanceKey','release','file','pair','keyPin']);
  safe([reg.operationId,reg.storeId,reg.deploymentId,reg.oldStoreId,reg.oldBoot,reg.permitId].every(uuid)&&
    reg.dbId===cfg.dbId&&reg.vmId===cfg.deployment.vmId&&reg.oldStoreId===originalStore&&reg.storeId!==reg.oldStoreId&&
    reg.deploymentId!==originalDeployment&&[reg.initialHigh,reg.oldHigh,reg.floorEpoch,reg.revision].every(positive)&&
    reg.initialHigh>=reg.oldHigh&&diskId(reg.file)&&reg.taskKey!==reg.maintenanceKey&&
    [reg.planDigest,reg.chain,reg.permitHash,reg.tools,reg.taskKey,reg.maintenanceKey,reg.release,reg.pair,reg.keyPin].every(hex),
    'DOMAIN_REGISTRATION');
  return reg;
}

export function readRegistration(db,cfg){
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='linux_guest_domain'").get())return null;
  const row=db.prepare('SELECT * FROM linux_guest_domain WHERE k=1').get();
  safe(row,'DOMAIN_REGISTRATION');
  const reg=validateRegistration(JSON.parse(row.registration),cfg);
  const head=db.prepare('SELECT instance,high FROM guest_head WHERE k=1').get();
  safe(row.registration===canonical(reg)&&row.registrationDigest===digest(reg)&&head?.instance===reg.storeId&&
    head.high>=reg.initialHigh,'DOMAIN_REGISTRATION');
  return reg;
}

export function publishRegistration(journal,reg){
  const db=journal.db;
  validateRegistration(reg,journal.config);
  db.exec('BEGIN IMMEDIATE');
  try{
    const old=readRegistration(db,journal.config);
    if(old)safe(digest(old)===digest(reg),'DOMAIN_CONFLICT');
    else{
      safe(journal.owner.controllerEpoch===reg.floorEpoch&&journal.row().pending===null,'DOMAIN_CHECKPOINT');
      db.exec(`CREATE TABLE linux_guest_domain(k INTEGER PRIMARY KEY CHECK(k=1),registration TEXT NOT NULL,
        registrationDigest TEXT NOT NULL) STRICT`);
      journal.update('UPDATE guest_head SET instance=?,high=? WHERE k=1 AND instance=? AND high=?',
        reg.storeId,reg.initialHigh,reg.oldStoreId,reg.oldHigh);
      db.prepare('INSERT INTO linux_guest_domain VALUES(1,?,?)').run(canonical(reg),digest(reg));
    }
    db.exec('COMMIT');
  }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
  return reg;
}

export function readyDomain(reg,ready,now=Date.now()){
  shape(ready,['observedAt','storeId','release','permitId','file','pair','boot','agent','epoch','writer','high','chain',
    'r1','adapter','guest','maintenance','oldKeysDenied','oldDomainDenied','spentDenied','revokedDenied','expiredDenied','paused','dispatchable']);
  safe(positive(ready.observedAt)&&ready.observedAt<=now&&now-ready.observedAt<=60000&&
    ['storeId','release','permitId','file','pair','chain'].every(k=>ready[k]===reg[k])&&
    [ready.boot,ready.agent,ready.writer].every(uuid)&&ready.boot!==reg.oldBoot&&positive(ready.epoch)&&ready.epoch>reg.floorEpoch&&
    ready.high===reg.initialHigh&&['r1','adapter','guest','maintenance','oldKeysDenied','oldDomainDenied','spentDenied','revokedDenied','expiredDenied','paused']
      .every(k=>ready[k]===true)&&ready.dispatchable===false,'DOMAIN_READY');
  return ready;
}

export function registrationFrom(plan,approval,writer,stage,cfg){
  const {next,old}=plan;
  shape(stage,['file','image','pair','chain','high','writer','detached','acl']);
  const chain=digest({version:1,kind:'NEW_GUEST_DOMAIN',operationId:plan.operationId,registration:approval,
    storeId:next.storeId,deploymentId:next.deploymentId,floor:next.high});
  safe(stage.file!==old.file&&hex(stage.image)&&stage.detached===true&&stage.acl===true&&stage.chain===chain&&
    stage.high===next.high&&digest(stage.writer)===digest(writer)&&writer.controllerEpoch===plan.expected.controllerEpoch+1,
    'DOMAIN_TARGET');
  return validateRegistration({operationId:plan.operationId,planDigest:approval,dbId:plan.dbId,vmId:plan.vmId,
    oldStoreId:old.storeId,oldHigh:old.high,storeId:next.storeId,deploymentId:next.deploymentId,initialHigh:next.high,
    chain,floorEpoch:writer.controllerEpoch,oldBoot:plan.proof.oldBoot,permitId:next.permitId,permitHash:next.permitHash,
    revision:next.revision,tools:next.tools,taskKey:next.taskKey,maintenanceKey:next.maintenanceKey,release:plan.release,
    file:stage.file,pair:stage.pair,keyPin:plan.keyPin},cfg);
}

export function openDomain(reg,ready,live,expectedDigest){
  safe(digest(ready)===expectedDigest&&live.scope==='linux-dev'&&live.dispatchable===false&&live.occupied===false&&
    live.queue===0&&live.currentBlock==='ADMIN_PAUSED'&&live.controllerPhase==='CONTROL_READY'&&
    live.observedPower==='RUNNING'&&live.domain?.storeId===reg.storeId&&live.domain.release===reg.release&&
    live.domain.permitId===reg.permitId&&live.epoch===ready.epoch&&live.instanceId===ready.writer&&
    live.transport?.guestBoot===ready.boot&&live.transport?.guestAgent===ready.agent,'DOMAIN_OPEN');
}

export function openReceipt(reg,record){
  shape(record,['authorization','ready','openedAt']);
  const grant=signedDomain(reg,record.authorization);
  shape(grant,['operationId','planDigest','action','phaseDigest','sequence','issued','expires','facts']);
  safe(grant.operationId===reg.operationId&&grant.planDigest===reg.planDigest&&grant.action==='Open'&&
    grant.facts?.readyDigest===digest(record.ready)&&record.ready.storeId===reg.storeId&&
    record.ready.release===reg.release&&record.ready.permitId===reg.permitId&&positive(record.openedAt)&&
    grant.issued<=record.openedAt&&record.openedAt<grant.expires,'DOMAIN_OPEN');
  return record;
}
