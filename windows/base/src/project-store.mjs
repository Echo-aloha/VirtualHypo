import {DatabaseSync} from 'node:sqlite';
import {randomUUID,createHash} from 'node:crypto';
import {lstatSync,realpathSync,statfsSync,openSync,closeSync} from 'node:fs';
import {dirname} from 'node:path';
import {workspaceCleanupConfirmed, canonical,digest,requireThat as need,shape,uuid} from './task-model.mjs';
import {B,requestFor,readProject,unframe,block,packet,batch} from './project-model.mjs';
import {hash} from './request.mjs';

const schema=[
  'CREATE TABLE uploads(id TEXT PRIMARY KEY,sid TEXT NOT NULL,k TEXT NOT NULL,rd TEXT NOT NULL,meta TEXT NOT NULL,expires INTEGER NOT NULL,at INTEGER NOT NULL,job TEXT,phase TEXT NOT NULL,UNIQUE(sid,k)) STRICT',
  'CREATE TABLE parts(id TEXT NOT NULL,pos INTEGER NOT NULL,sum TEXT NOT NULL,body BLOB NOT NULL,PRIMARY KEY(id,pos)) WITHOUT ROWID,STRICT',
  'CREATE TABLE intents(id TEXT NOT NULL,epoch INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(id,epoch)) STRICT',
  'CREATE TABLE outputs(id TEXT PRIMARY KEY,job TEXT NOT NULL,name TEXT NOT NULL,size INTEGER NOT NULL,sum TEXT NOT NULL,at INTEGER NOT NULL,sealed INTEGER NOT NULL,UNIQUE(job,name)) STRICT'
];
// Explicitly provision this separate database in the protected node state directory.
export function provision(file){
  closeSync(openSync(file,'wx',0o600));
  const db=new DatabaseSync(file);
  try{db.exec('BEGIN IMMEDIATE;'+schema.join(';')+';PRAGMA user_version=2;COMMIT');}finally{db.close();}
}
export class ProjectStore {
  constructor(file,store,sid){
    const stat=lstatSync(file);
    need(stat.isFile()&&stat.nlink===1&&realpathSync(file)===file&&stat.size>0,'SPOOL_PATH');
    this.file=file;this.store=store;this.sid=sid;
    this.db=new DatabaseSync(file);
    this.db.exec('PRAGMA trusted_schema=OFF;PRAGMA synchronous=FULL;PRAGMA busy_timeout=500;PRAGMA cache_size=-2048;PRAGMA max_page_count=524288');
    const catalog=this.db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' ORDER BY rowid").all();
    need(canonical(catalog.map(r=>r.sql))===canonical(schema)&&this.one('PRAGMA user_version').user_version===2&&
      this.one('PRAGMA quick_check').quick_check==='ok','SPOOL_INTEGRITY','STORAGE');
    this.db.exec('PRAGMA secure_delete=ON');
    const sessions=this.db.prepare("SELECT DISTINCT json_extract(meta,'$.session') id,json_extract(meta,'$.boot') boot FROM uploads WHERE sid=? AND json_type(meta,'$.session') IS NOT NULL").all(sid);
    need(sessions.length<=1&&sessions.every(x=>uuid(x.id)&&(x.boot===null||uuid(x.boot))),'SESSION_SPLIT','STORAGE');
    this.session=sessions[0]?.id??randomUUID();
    this.boot=sessions[0]?.boot??null;
  }
  bindBoot(boot){
    need(uuid(boot)&&(!this.boot||this.boot===boot),'SESSION_CHANGED','EVIDENCE');
    if(!this.boot){
      this.run("UPDATE uploads SET meta=json_set(meta,'$.boot',?) WHERE sid=? AND json_extract(meta,'$.session')=?",boot,this.sid,this.session);
      this.boot=boot;
    }
  }
  pendingSession(){
    return !!this.one("SELECT 1 FROM uploads WHERE sid=? AND json_extract(meta,'$.session')=? LIMIT 1",this.sid,this.session);
  }
  reading(job){
    const r=this.one("SELECT id FROM uploads WHERE job=? AND sid=? AND phase<>'RELEASED'",job,this.sid);
    if(r)this.touch(r.id);
  }
  busy(){
    return !!this.one("SELECT 1 FROM uploads WHERE sid=? AND json_extract(meta,'$.session')=? AND json_extract(meta,'$.busyUntil')>? LIMIT 1",this.sid,this.session,Date.now());
  }
  touch(id){
    this.run("UPDATE uploads SET meta=json_set(meta,'$.busyUntil',min(expires,?)) WHERE id=? AND sid=? AND json_extract(meta,'$.session')=? AND phase<>'RELEASED'",
      Date.now()+90000,id,this.sid,this.session);
  }
  endSession(power){
    const v=this.store.inspect();
    need(power==='OFF'&&v.node.power==='OFF'&&!v.slot&&!v.queued.length&&v.node.eligibility==='CLOSED'&&!this.busy(),'SESSION_BUSY');
    this.sweep();
    const rows=this.db.prepare("SELECT * FROM uploads WHERE sid=? AND json_extract(meta,'$.session')=?").all(this.sid,this.session);
    for(const r of rows){
      const id=this.store.lookup(this.sid,r.k);
      if(id&&r.phase!=='RELEASED')this.release({action:'abandon',id},true,'EXPIRED');
    }
    const summary=this.store.endSession(this.file,this.sid,this.session,this.boot);
    this.session=randomUUID();this.boot=null;
    return summary;
  }
  one(sql,...params){return this.db.prepare(sql).get(...params);}
  run(sql,...params){return this.db.prepare(sql).run(...params);}
  tx(fn){
    this.db.exec('BEGIN IMMEDIATE');
    try{const x=fn();this.db.exec('COMMIT');return x;}
    catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}
  }
  space(){const x=statfsSync(dirname(this.file));need(x.bavail*x.bsize>=128*1024**2,'SPOOL_SPACE');}
  close(){this.db.close();}
  row(id){
    const r=this.one('SELECT * FROM uploads WHERE id=? AND sid=?',id,this.sid);
    need(r&&uuid(id),'UPLOAD_UNKNOWN');return r;
  }
  bytes(id,offset,n,unit=B.local){
    const buf=Buffer.alloc(n);
    for(let i=0;i<n;){
      const at=offset+i,pos=at-at%unit;
      const p=this.one('SELECT sum,body FROM parts WHERE id=? AND pos=?',id,pos);
      need(p&&hash(p.body)===p.sum&&p.body.length>at-pos,'SPOOL_DAMAGED','STORAGE');
      const len=Math.min(n-i,p.body.length-at+pos);
      buf.set(p.body.subarray(at-pos,at-pos+len),i);i+=len;
    }
    return buf;
  }
  insertParts(id,at,b,unit){
    for(let i=0;i<b.length;i+=unit){
      const p=b.subarray(i,i+unit);
      this.run('INSERT INTO parts VALUES(?,?,?,?)',id,at+i,hash(p),p);
    }
  }
  storage(q,admit){
    shape(q,['action'],['after']);
    const size=p=>{try{const s=lstatSync(p);need(s.isFile()&&s.nlink===1,'SPOOL_OBJECT');return s.size;}
      catch(e){if(e.code==='ENOENT')return 0;throw e;}};
    const dbBytes=size(this.file),free=statfsSync(dirname(this.file));
    const available=free.bavail*free.bsize,maxBytes=2147483648;
    const sidecars=['-wal','-shm','-journal'].map(s=>size(this.file+s));
    const reusable=this.one('PRAGMA freelist_count').freelist_count*this.one('PRAGMA page_size').page_size;
    need(Number.isSafeInteger(q.after??0)&&(q.after??0)>=0,'PAGE');
    const list=this.db.prepare('SELECT rowid,* FROM uploads WHERE sid=? AND rowid>? ORDER BY rowid LIMIT 33').all(this.sid,q.after??0);
    const rows=list.slice(0,32).map(r=>{
      need(r,'UPLOAD_UNKNOWN');
      const ref=this.store.lookup(this.sid,r.k);
      const item={cursor:r.rowid,uploadId:r.id,id:r.job,bytes:r.at,state:r.phase,previewBytes:0};
      if(!r.job){
        if(r.phase==='OPEN'&&r.expires<=Date.now()&&!ref&&!this.one('SELECT 1 FROM intents WHERE id=?',r.id))item.previewBytes=r.at;
        return item;
      }
      if(r.phase==='RELEASED')return {...item,bytes:0,outputBytes:0};
      const {job}=this.store.get(this.sid,r.job);
      return {...item,state:job.phase,outputBytes:this.one('SELECT coalesce(sum(at),0) n FROM outputs WHERE job=?',r.job).n};
    });
    return {dbBytes,sidecars,reusable,available,maxBytes,warning:available<256*1024**2||dbBytes-reusable>0.8*maxBytes,
      rows,next:list.length>32?rows.at(-1).cursor:null};
  }
  temporary(id){
    return !!this.one("SELECT 1 FROM uploads WHERE job=? AND sid=? AND json_extract(meta,'$.releaseVersion')=2",id,this.sid);
  }
  sweep(ownerClosing=false){
    const now=Date.now();
    for(const r of this.db.prepare("SELECT * FROM uploads WHERE sid=? AND phase<>'RELEASED' AND json_extract(meta,'$.releaseVersion')=2").all(this.sid)){
      const id=this.store.lookup(this.sid,r.k);  // retained tombstones are excluded above
      if(!id){
        if(!r.job&&['OPEN','SEALED'].includes(r.phase)&&(r.expires<=now||ownerClosing&&JSON.parse(r.meta).session===this.session)&&!this.one('SELECT 1 FROM intents WHERE id=?',r.id))
          this.tx(()=>{this.run('DELETE FROM parts WHERE id=?',r.id);this.run('DELETE FROM uploads WHERE id=?',r.id);});
        continue;
      }
      const {job,closedAt,delivery,reset}=this.store.get(this.sid,id);
      if(job.phase!=='CLOSED'||job.requestDigest!==r.rd||job.disputed||JSON.parse(r.meta).busyUntil>now)continue;
      if(!r.job&&r.phase==='SEALED')this.run("UPDATE uploads SET job=?,phase='QUEUED' WHERE id=?",id,r.id);
      if(reset&&reset.abandon===true&&job.verdict==='INDETERMINATE'&&reset.attemptId===job.attemptId&&
         r.job===id&&reset.jobId===id&&this.store.inspect().slot===null){
        this.tx(()=>{
          for(const x of this.db.prepare('SELECT id FROM outputs WHERE job=?').all(id))this.run('DELETE FROM parts WHERE id=?',x.id);
          this.run('DELETE FROM outputs WHERE job=?',id);
          this.erase(r,'RESET_ABANDONED');
        });
      }else if(!job.attemptId)this.discardInput(id);
      else if(Number.isSafeInteger(closedAt)&&closedAt>0&&Math.min(r.expires,closedAt+B.retentionSeconds*1000)<=now&&
        ((job.cleanup==='CONFIRMED'&&job.verdict!=='INDETERMINATE')||delivery))this.release({action:'abandon',id},true,'EXPIRED');
    }
  }
  discardInput(id){
    const {job,result,receipt}=this.store.get(this.sid,id);
    if(job.phase!=='CLOSED'||job.attemptId||job.disputed||job.execution!=='NOT_STARTED'||job.cleanup!=='NOT_REQUIRED'||
       !['CANCELLED','FAILED'].includes(job.verdict)||result||receipt||this.store.inspect().slot?.jobId===id)return;
    this.tx(()=>{
      const r=this.one('SELECT * FROM uploads WHERE job=? AND sid=?',id,this.sid);
      if(!r||r.phase==='RELEASED'||JSON.parse(r.meta).releaseVersion!==2)return;
      need(['QUEUED','UPLOADING','GUEST_SEALED'].includes(r.phase)&&r.rd===job.requestDigest&&
        this.store.lookup(this.sid,r.k)===id&&!this.one('SELECT 1 FROM outputs WHERE job=?',id),'RETAIN');
      this.erase(r,'NOT_STARTED');
    });
  }
  erase(r,reason){
    this.run('DELETE FROM parts WHERE id=?',r.id);
    this.run('DELETE FROM intents WHERE id=?',r.id);
    const {session,boot}=JSON.parse(r.meta);
    if(session)need(session===this.session&&boot===this.boot,'SESSION_CHANGED','STORAGE');
    this.run("UPDATE uploads SET phase='RELEASED',meta=? WHERE id=?",canonical({releaseVersion:2,reason,...(session?{session,boot}:{})}),r.id);
  }
  release(q,admit,reason=q.action==='abandon'?'ABANDONED':'DELIVERED'){
    const discard=q.action==='abandon';
    shape(q,discard?['action','id']:['action','id','resultDigest','receiptDigest','delivered']);
    need(admit&&uuid(q.id),'ADMISSION_CLOSED');
    const view=this.store.inspect();
    need(view.slot?.jobId!==q.id&&!view.queued.includes(q.id)&&view.node.eligibility!=='QUARANTINED','BUSY');
    const {job,result,receipt:original,delivery}=this.store.get(this.sid,q.id);
    const receipt=original??delivery?.receipt;
    if(discard)q={...q,resultDigest:job.resultDigest,receiptDigest:job.receiptDigest??delivery?.receiptDigest};
    need(job.phase==='CLOSED'&&(delivery||['PASSED','FAILED','TIMED_OUT','CANCELLED'].includes(job.verdict))&&!job.disputed&&['VERIFIED','MISSING'].includes(job.artifacts)&&
      (delivery||job.cleanup==='CONFIRMED')&&receipt?.success===true&&receipt.processesZero===true&&
      workspaceCleanupConfirmed(receipt)&&receipt.protectedRootVerified===true&&
      (job.receiptDigest??delivery?.receiptDigest)===q.receiptDigest&&digest(receipt)===q.receiptDigest&&
      job.resultDigest===q.resultDigest&&digest(result)===q.resultDigest&&
      job.jobId===q.id&&uuid(job.attemptId)&&uuid(job.cleanupOpId)&&
      receipt.source===(result.targetBinding.platform==='windows'?'WINDOWS_JOB_OBJECT':'LINUX_CGROUP_V2')&&
      ['SUCCEEDED','FAILED','TIMED_OUT','CANCELLED'].includes(result.execution)&&receipt.manifestDigest===job.manifestDigest&&
      receipt.resultDigest===q.resultDigest&&receipt.cleanupOpId===job.cleanupOpId&&
      result.targetBinding.jobId===q.id&&result.targetBinding.attemptId===job.attemptId&&
      result.targetBinding.requestDigest===job.requestDigest&&digest(receipt.targetBinding)===digest(result.targetBinding),
      'RETAIN');
    const files=result.files.filter(f=>!f.missing);
    const manifest=result.files.map(({path,size,sha256,missing})=>missing===true?{path,status:'MISSING'}:
      {path,size,sha256,status:'VERIFIED'}).sort((a,b)=>Buffer.compare(Buffer.from(a.path),Buffer.from(b.path)));
    need(job.manifestDigest===digest(manifest)&&files.every(f=>f.external===true)&&
      new Set(result.files.map(f=>f.path)).size===result.files.length&&
      (discard||canonical(q.delivered)===canonical(files.map(({path,size,sha256})=>({path,size,sha256})))),'DELIVERY_REQUIRED');
    return this.tx(()=>{
      const rows=this.db.prepare('SELECT * FROM uploads WHERE sid=? AND job=?').all(this.sid,q.id);
      need(rows.length===1,'RETAIN');
      const r=rows[0],meta=JSON.parse(r.meta);
      need(meta.releaseVersion===2&&r.rd===job.requestDigest&&this.store.lookup(this.sid,r.k)===q.id,'RETAIN');
      const done={jobId:q.id,state:'RELEASED',receiptDigest:q.receiptDigest,reason:meta.reason??reason};
      if(r.phase==='RELEASED')return done;
      need(meta.task.idempotencyKey===r.k&&requestFor(meta.task,meta.project).requestDigest===r.rd,'RETAIN');
      need(r.phase==='GUEST_SEALED'&&r.at===meta.project.size&&
        hash(this.bytes(r.id,0,r.at))===meta.project.sha256,'RETAIN');
      const outs=this.db.prepare('SELECT * FROM outputs WHERE job=?').all(q.id);
      need(outs.length===files.length,'RETAIN');
      for(const f of files){
        const x=outs.find(o=>o.name===f.path);
        need(x?.sealed===1&&x.id===digest([result.targetBinding,f])&&x.at===f.size&&x.size===f.size&&
          x.sum===f.sha256&&hash(this.bytes(x.id,0,x.size,B.chunk))===x.sum,'RETAIN');
      }
      for(const id of outs.map(o=>o.id))this.run('DELETE FROM parts WHERE id=?',id);
      this.run('DELETE FROM outputs WHERE job=?',q.id);
      this.erase(r,reason);
      return done;
    });
  }
  local(q,admit,streaming=false){
    if(q.action==='release'||q.action==='abandon')return this.release(q,admit);
    const {action,uploadId:id}=q;
    if(action==='storage')return this.storage(q,admit);
    if(action==='stat'||action==='get'){
      shape(q,['action','id','name'],action==='get'?['offset','adaptive']:[]);
      need(uuid(q.id)&&typeof q.name==='string','ARTIFACT');
      const {result,job}=this.store.get(this.sid,q.id);
      const f=result?.files.find(x=>x.path===q.name);
      const row=this.one('SELECT * FROM outputs WHERE job=? AND name=?',q.id,q.name);
      need(job.phase==='CLOSED'&&f?.external===true&&row?.sealed&&row.sum===f.sha256&&row.size===f.size,'ARTIFACT_NOT_READY');
      const upload=this.one('SELECT id,expires FROM uploads WHERE job=? AND sid=?',q.id,this.sid);
      need(upload&&Date.now()<upload.expires,'DELIVERY_EXPIRED');
      this.touch(upload.id);
      const meta={size:f.size,sha256:f.sha256};
      if(action==='stat')return meta;
      need(Number.isSafeInteger(q.offset)&&q.offset>=0&&q.offset%B.local===0&&q.offset<f.size,'OFFSET');
      const units=q.adaptive===true&&q.offset?batch:1;
      return {...meta,block:packet(q.offset,this.bytes(row.id,q.offset,Math.min(B.local*units,f.size-q.offset),B.chunk),B.local)};
    }
    if(action==='begin'){
      shape(q,['action','task','project']);const x=requestFor(q.task,q.project);
      const k=x.idempotencyKey;
      if(admit)this.sweep();
      let r=this.one('SELECT * FROM uploads WHERE sid=? AND k=?',this.sid,k);
      if(r?.phase==='RELEASED')need(this.store.lookup(this.sid,k)===r.job,'RETIRED_KEY');
      if(r?.phase==='SEALED'&&!r.job){
        const existing=this.store.lookup(this.sid,k);
        if(existing && r.rd===x.requestDigest){
          const prior=this.store.get(this.sid,existing).job;
          need(prior.requestDigest===r.rd&&(!streaming||existing===JSON.parse(r.meta).taskId),'IDEMPOTENCY_CONFLICT');
          this.run("UPDATE uploads SET job=?,phase='QUEUED' WHERE id=?",existing,r.id);
          r=this.row(r.id);
        }
      }
      if(!r){
        need(admit,'ADMISSION_CLOSED');this.space();
        need(!this.one("SELECT 1 FROM uploads WHERE sid='RETIRED' AND k=?",digest([this.sid,k])),'RETIRED_KEY');
        need(!this.store.lookup(this.sid,k)&&this.one("SELECT count(*) n FROM uploads WHERE phase='OPEN'").n<8,'BUSY_OR_CONFLICT');
        const uid=randomUUID();
        const packageId=streaming?randomUUID():null;
        this.run("INSERT INTO uploads VALUES(?,?,?,?,?,?,0,NULL,'OPEN')",uid,this.sid,k,x.requestDigest,canonical({...q,
          ...(packageId?{packageId,taskId:uid,streamRequestId:streaming.requestId}:{}),
          releaseVersion:2,session:this.session,boot:this.boot,busyUntil:Date.now()+90000}),
          Date.now()+B.retentionSeconds*1000);
        r=this.row(uid);
      }
      need(r.rd===x.requestDigest,'IDEMPOTENCY_CONFLICT');
      return this.view(r);
    }
    if(action==='status'){shape(q,['action','uploadId']);return this.view(this.row(id));}
    need(admit&&uuid(id),'ADMISSION_CLOSED');
    const r=this.row(id);
    need(r.phase!=='RELEASED','RELEASED');
    const meta=JSON.parse(r.meta),x=requestFor(meta.task,meta.project);
    need(x.requestDigest===r.rd&&x.idempotencyKey===r.k,'META_DRIFT');
    if(action==='put'){
      shape(q,['action','uploadId','block']);
      need(r.phase==='OPEN'&&r.expires>Date.now(),'UPLOAD_EXPIRED');
      const b=unframe(q.block,meta.project.size,B.local),at=q.block.offset;
      if(at<r.at)need(this.bytes(id,at,b.length).equals(b),'BLOCK_CONFLICT');
      else{
        need(at===r.at,'OFFSET');
        this.tx(()=>{
          this.insertParts(id,at,b,B.local);
          this.run('UPDATE uploads SET at=at+? WHERE id=?',b.length,id);
        });
      }
      this.touch(id);
      return this.view(this.row(id));
    }
    shape(q,['action','uploadId']);need(action==='commit','ACTION');
    if(r.job)return this.view(r);
    this.prepareCommit(id);
    need(!streaming||meta.taskId===id&&uuid(meta.packageId),'PROJECT_PACKAGE_BINDING');
    const job=this.store.submitProject(this.sid,x,{uploadId:id,requestDigest:r.rd},streaming?meta.taskId:null);
    this.run("UPDATE uploads SET job=?,phase='QUEUED',meta=json_remove(meta,'$.busyUntil') WHERE id=?",job,id);
    return this.view(this.row(id));
  }
  packageInput(id) {
    const row=this.row(id),meta=JSON.parse(row.meta);
    const parsed=requestFor(meta.task,meta.project);
    need(meta.taskId===id&&uuid(meta.packageId)&&uuid(meta.streamRequestId)&&meta.session===this.session&&meta.boot===this.boot&&
      parsed.requestDigest===row.rd,'PROJECT_PACKAGE_BINDING');
    return {...parsed,meta,row};
  }
  *packageBytes(id,active) {
    const {row,request}=this.packageInput(id);
    need(['QUEUED','UPLOADING','GUEST_SEALED'].includes(row.phase)&&row.job===id,'TRANSFER_BINDING');
    for(let at=0;at<request.project.size;at+=65536){
      need(active(),'TRANSFER_PAUSED');
      yield this.bytes(id,at,Math.min(65536,request.project.size-at));
    }
  }
  async storePackageArtifact(binding,file,parts,active){
    const id=digest([binding,{...file,external:true}]);
    this.space();
    this.run('INSERT OR IGNORE INTO outputs VALUES(?,?,?,?,?,0,0)',id,binding.jobId,file.path,file.size,file.sha256);
    const row=this.one('SELECT * FROM outputs WHERE id=?',id);
    need(row.sum===file.sha256&&row.size===file.size&&row.job===binding.jobId&&row.name===file.path,'OUTPUT_BINDING');
    const digestFile=createHash('sha256');
    let at=0,buffer=Buffer.alloc(0);
    const put=buf=>{
      need(active(),'TRANSFER_PAUSED');
      if(at<row.at)need(at+buf.length<=row.at&&this.bytes(id,at,buf.length,B.chunk).equals(buf),'OUTPUT_CONFLICT');
      else this.tx(()=>{
        this.insertParts(id,at,buf,B.chunk);
        this.run('UPDATE outputs SET at=at+? WHERE id=?',buf.length,id);
      });
      digestFile.update(buf);
      at+=buf.length;
    };
    for await(const bytes of parts){
      buffer=Buffer.concat([buffer,bytes]);
      if(buffer.length>=B.chunk){put(buffer.subarray(0,B.chunk));buffer=buffer.subarray(B.chunk);}
    }
    if(buffer.length)put(buffer);
    need(at===file.size&&digestFile.digest('hex')===file.sha256,'ARTIFACT_DIGEST','EVIDENCE');
    this.run('UPDATE outputs SET sealed=1 WHERE id=? AND at=size',id);
  }
  *packageArtifactBytes(binding,file){
    const id=digest([binding,file]);
    const row=this.one('SELECT * FROM outputs WHERE id=?',id);
    need(row?.sealed&&row.sum===file.sha256&&row.size===file.size&&row.job===binding.jobId&&row.name===file.path,
      'ARTIFACT_NOT_READY');
    for(let at=0;at<file.size;at+=65536)yield this.bytes(id,at,Math.min(65536,file.size-at),B.chunk);
  }
  prepareCommit(id){
    const r=this.row(id), meta=JSON.parse(r.meta);
    const x=requestFor(meta.task,meta.project);
    need(x.requestDigest===r.rd&&x.idempotencyKey===r.k,'META_DRIFT');
    if(r.job)return this.view(r);
    need(r.at===meta.project.size&&r.expires>Date.now()&&['OPEN','SEALED'].includes(r.phase),'INCOMPLETE');
    if(r.phase==='OPEN'){
      readProject(x.request,(at,n)=>this.bytes(id,at,n));
      need(this.run("UPDATE uploads SET phase='SEALED' WHERE id=? AND phase='OPEN'",id).changes===1,'TRANSFER_BINDING');
    }
    return this.view(this.row(id));
  }
  view(r){return {uploadId:r.id,requestDigest:r.rd,offset:r.at,phase:r.phase,jobId:r.job,expires:r.expires};}
  async upload(jobId,input,writer,send,active){
    const {snapshot:{uploadId,requestDigest},request:{project}}=input;
    const r=this.row(uploadId);
    need(r.phase!=='RELEASED'&&r.rd===requestDigest&&(!r.job||r.job===jobId)&&r.phase!=='OPEN'&&
      this.store.lookup(this.sid,r.k)===jobId,'TRANSFER_BINDING','STORAGE');
    readProject(input.request,(at,n)=>this.bytes(uploadId,at,n));
    const binding={jobId,uploadId,requestDigest,projectDigest:project.sha256};
    const intent=canonical({binding,writer,project});
    this.tx(()=>{
      this.run('INSERT OR IGNORE INTO intents VALUES(?,?,?)',uploadId,writer.controllerEpoch,intent);
      need(this.one('SELECT body FROM intents WHERE id=? AND epoch=?',uploadId,writer.controllerEpoch).body===intent,'INTENT_CONFLICT');
      this.run("UPDATE uploads SET job=?,phase='UPLOADING' WHERE id=?",jobId,uploadId);
    });
    const call=async data=>{
      need(active(),'TRANSFER_PAUSED');
      const x=await send({binding,...data});
      need(active(),'TRANSFER_PAUSED'); // cancellation can retire the parts while the RPC is in flight
      shape(x.meta,['offset','sealed','sha256']);
      need(x.status==='TRANSFER'&&typeof x.meta.sealed==='boolean'&&x.meta.sha256===project.sha256,'UPLOAD_REPLY');
      return x.meta;
    };
    const start=await call({action:'open',project});
    let at=start.offset;
    need(Number.isSafeInteger(at)&&at>=0&&at<=project.size&&(at===project.size||at%B.chunk===0),'CURSOR');
    while(at<project.size){
      const bytes=this.bytes(uploadId,at,Math.min(at?batch*B.chunk:B.chunk,project.size-at));
      const data=packet(at,bytes);
      const ack=await call({action:'put',block:data});
      at+=data.length;need(ack.offset===at,'OFFSET');
    }
    const end=await call({action:'seal'});
    need(end.sealed===true&&end.offset===project.size,'SEAL');
    this.run("UPDATE uploads SET phase='GUEST_SEALED' WHERE id=? AND phase='UPLOADING'",uploadId);
  }
  async receive(binding,files,send){
    for(const f of files){
      if(f.missing)continue;
      const id=digest([binding,f]);
      this.space();
      this.run('INSERT OR IGNORE INTO outputs VALUES(?,?,?,?,?,0,0)',id,binding.jobId,f.path,f.size,f.sha256);
      const r=this.one('SELECT * FROM outputs WHERE id=?',id);
      need(r&&r.sum===f.sha256&&r.size===f.size&&r.job===binding.jobId&&r.name===f.path,'OUTPUT_BINDING');
      let at=r.at;
      while(at<f.size){
        const x=await send({action:'get',binding,name:f.path,offset:at});
        shape(x.meta,['sha256','block']);
        need(x.status==='TRANSFER'&&x.meta.sha256===f.sha256&&x.meta.block.offset===at,'ARTIFACT_REPLY');
        const b=unframe(x.meta.block,f.size);
        this.tx(()=>{
          this.insertParts(id,at,b,B.chunk);
          this.run('UPDATE outputs SET at=at+? WHERE id=?',b.length,id);
        });
        at+=b.length;
      }
      const h=createHash('sha256');
      for(let i=0;i<f.size;i+=B.chunk)h.update(this.bytes(id,i,Math.min(B.chunk,f.size-i),B.chunk));
      need(at===f.size&&h.digest('hex')===f.sha256,'ARTIFACT_DIGEST','EVIDENCE');
      this.run('UPDATE outputs SET sealed=1 WHERE id=?',id);
    }
  }
}
