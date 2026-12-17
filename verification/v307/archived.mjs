// Offline, synthetic SQLite only. No installed paths or service imports.
import fs from 'node:fs';
import {randomUUID as id} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {canonical,digest,uuid,requireThat} from '../../linux/image/Controller/src/task-model.mjs';
const read=f=>fs.readFileSync(new URL('../../linux/image/Controller/src/'+f,import.meta.url),'utf8');
const code=read('task-store.mjs.in');
function piece(a,b){
 const i=code.indexOf(a),j=code.indexOf(b,i);
 assert(i>=0&&j>i);return code.slice(i,j);
}
const db=new DatabaseSync(':memory:');
db.exec('CREATE TABLE uploads(id,sid,k,rd,meta,job,phase); CREATE TABLE intents(id,epoch,body);'+
 'CREATE TABLE jobs(jobId,submitterSid,platform,requestDigest,facts,version); CREATE TABLE idempotency_index(nodeId,submitterSid,idempotencyKey,jobId,requestDigest);'+
 'CREATE TABLE execution_attempts(jobId,attemptId,binding,workerClaimId,createdAt); CREATE TABLE maintenance_events(operationId,scope,evidence);'+
 'CREATE TABLE state_events(jobId,attemptId,actor,code,eventId,binding,beforeState,afterState,evidence,at);'+
 'CREATE TABLE verdicts(jobId,reason,snapshot); CREATE TABLE execution_results(attemptId); CREATE TABLE cleanup_intents(attemptId)');
const Store=Function('db','digest','uuid','requireThat','beforeSendReasons',
 piece('const equalOwner','function verifyNoStart')+
 'return class {#db=db;#live=true;#owner={controllerEpoch:99};#deployment={nodeId:1};'+
 piece('  #get(sql','  #run(')+piece('  #job(jobId','  #event(')+piece('  #lookup(sid','  lookup(context')+
 piece('  #noSendProof','  hasNoSendSettlement')+piece('  archivedTransfer','  #archiveInput')+'}')(db,digest,uuid,requireThat,['TOOLS']);
const store=new Store(),sid='synthetic',boot=id(),session=id();
const projects={db,store,sid,boot,session,busy:()=>false};
const view={node:{eligibility:'CLOSED',power:'RUNNING',agentHealth:'HEALTHY'},queued:[],slot:null};
function load(text){
 return Function(text.slice(text.includes('function archived(')?text.indexOf('function archived('):text.indexOf('export function delivered(')).replaceAll('export ','')+'\nreturn delivered')();
}
const delivered=load(read('handoff.mjs.in'));
const insert=(table,...v)=>db.prepare('INSERT INTO '+table+' VALUES('+v.map(()=>'?').join(',')+')').run(...v);
const jobs=[];
for(const [controllerEpoch,kind] of [[57,'AR_NO_START'],[60,'SESSION_RECOVERED'],[61,'SESSION_RECOVERED'],[63,'SESSION_RECOVERED'],[64,'RUN_NOT_SENT']]){
 const uploadId=id(),key=id(),jobId=id(),attemptId=id(),requestDigest=digest(key),eventId=id();
 const writer={controllerEpoch,controllerInstanceId:id(),bootId:id(),agentInstanceId:id()};
 const binding={...writer,attemptId,jobId,requestDigest};
 const intent={writer,binding:{uploadId,jobId,requestDigest}};
 const a={kind,attemptId,session:id(),boot:writer.bootId,intentDigest:digest(intent)};
 const facts={attemptId,workerClaimId:id(),phase:'CLOSED',execution:'UNKNOWN',cleanup:controllerEpoch===63?'UNKNOWN':'PENDING',verdict:'INDETERMINATE'};
 if(kind==='RUN_NOT_SENT'){
  Object.assign(facts,{execution:'NOT_STARTED',cleanup:'NOT_REQUIRED',verdict:'FAILED'});
  const j={...facts,jobId,requestDigest,submitterSid:sid,platform:'linux',version:4};
  const receipt={kind:'ADAPTER_RUN_NOT_SENT',requestId:id(),recordedAt:3,reason:'TOOLS',binding};
  insert('verdicts',jobId,kind,canonical(j));
  insert('state_events',jobId,attemptId,'CONTROLLER',kind,eventId,canonical(binding),
   canonical({node:writer,job:{...j,phase:'RUN_INTENT',execution:'UNKNOWN',cleanup:'PENDING'}}),
   canonical({node:writer,job:j}),canonical(receipt),4);
  Object.assign(a,{eventId,receiptDigest:digest(receipt)});
 }else{
  a.operationId=id();if(kind==='AR_NO_START')a.proofDigest=digest(id());
  insert('maintenance_events',a.operationId,canonical({action:kind,attemptId,jobId}),canonical({proofDigest:a.proofDigest??null}));
 }
 insert('jobs',jobId,sid,'linux',requestDigest,canonical(facts),4);
 insert('execution_attempts',jobId,attemptId,canonical(binding),facts.workerClaimId,1);
 insert('idempotency_index',1,sid,key,jobId,requestDigest);
 insert('uploads',uploadId,sid,key,requestDigest,canonical({releaseVersion:2,archivedAssociation:a}),jobId,'GUEST_SEALED');
 insert('intents',uploadId,controllerEpoch,canonical(intent));jobs.push({jobId,a});
}
const check=()=>delivered(projects,view);
assert.equal(check(),false); // Never idle based on historical records alone.
const jobId=id(),receipt={success:true,processesZero:true,protectedRootVerified:true,targetBinding:{jobId}};
const job={jobId,phase:'CLOSED',verdict:'PASSED',cleanup:'CONFIRMED'};
store.get=(who,n)=>{assert.equal(who,sid);assert.equal(n,jobId);return {job,receipt}};
insert('uploads',id(),sid,id(),digest(id()),canonical({boot,session,reason:'DELIVERED'}),jobId,'RELEASED');
if(process.argv[2]){
 const prior=load(fs.readFileSync(process.argv[2],'utf8'));
 assert.equal(prior(projects,view),false);console.log('RC.3 reproduced false: five archived transfers + delivered job');
}
assert.equal(check(),true);
function reject(sql,...args){
 db.exec('SAVEPOINT test');db.prepare(sql).run(...args);assert.equal(check(),false,sql);db.exec('ROLLBACK TO test;RELEASE test');
}
for(const {jobId:j,a} of jobs){
 for(const bad of [{session},{boot},{intentDigest:digest(id())},{attemptId:id()},{kind:'UNKNOWN'},
  a.operationId?{operationId:id()}:{eventId:id()}])
  reject('UPDATE uploads SET meta=? WHERE job=?',canonical({releaseVersion:2,archivedAssociation:{...a,...bad}}),j);
 reject("UPDATE uploads SET meta=json_set(meta,'$.session',?) WHERE job=?",session,j);
 reject("UPDATE uploads SET meta='{}' WHERE job=?",j);
}
reject("UPDATE uploads SET phase='OPEN' WHERE job=?",jobId);
reject("UPDATE uploads SET phase='GUEST_SEALED' WHERE job=?",jobId);
reject("UPDATE uploads SET meta=json_set(meta,'$.reason','ABANDONED') WHERE job=?",jobId);
reject('DELETE FROM intents WHERE epoch=64');
reject("INSERT INTO uploads VALUES('pending',?,'k','d','{}',NULL,'OPEN')",sid);
reject("INSERT INTO uploads VALUES('pending',?,'k','d','{}','j','SEALED')",sid);
reject("UPDATE jobs SET facts=json_set(facts,'$.phase','RUN_INTENT')");
reject("DELETE FROM maintenance_events");
for(const change of [{phase:'RUN_INTENT'},{cleanup:'UNKNOWN'},{disputed:true}]){
 const save={...job};Object.assign(job,change);assert.equal(check(),false);Object.assign(job,save);delete job.disputed;
}
assert.equal(check(),true);
// Exercise the actual post-delivery decision as well as the predicate.
const controller=read('dev-service.mjs.in');
const publish=controller.slice(controller.indexOf("      if(cmd.action==='release' && reply.reason==="),
 controller.indexOf('      return {...reply,platform:role,scope,dispatchable:false};'));
assert(publish.includes("turn('idle')"));
const actions=[];
const onRelease=Function('delivered','projects','store','turn',`
 let released=false;
 const enabled=true,cmd={action:'release'},reply={reason:'DELIVERED'},guiHold=()=>false,admissionBlock=()=>null,rpc={status:()=>({})};
 return ()=>{ ${publish} }`)(delivered,projects,{inspect:()=>view},op=>{actions.push(op);return 'OK'});
job.cleanup='UNKNOWN';onRelease();assert.deepEqual(actions,[]);
job.cleanup='CONFIRMED';onRelease();onRelease();assert.deepEqual(actions,['idle']);
console.log('PASS exactly one Gate idle publication after current delivery only');
console.log('PASS five archived, current delivery required, detached forgeries and outstanding work denied');
db.close();
