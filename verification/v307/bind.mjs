// Offline: execute original module functions in one realm. No installed paths,
// service APIs, child processes or real transports. Persistent fixtures are private.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID,createHash} from 'node:crypto';
import {requireThat as need,uuid,digest,shape,workspaceCleanupConfirmed} from '../../windows/image/src/task-model.mjs';
import assert from 'node:assert/strict';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'vh-bind-'));
const readSource=file=>fs.readFileSync(new URL('../../windows/image/'+file,import.meta.url),'utf8');
function section(text,from,to){
  const i=text.indexOf(from),j=to?text.indexOf(to,i):text.length;
  assert(i>=0&&j>i,from);
  return text.slice(i,j).replaceAll('export ','');
}
function factory(names,body){return Function(...Object.keys(names),'"use strict";\n'+body)(...Object.values(names))}
const vmId=randomUUID(),sid='S-1-5-21-11-22-33-44';
const authText=readSource('src/windows-authority.mjs.in');
const auth=factory({createHash,digest,uuid,need,shape},section(authText,'const scope =','if (process.argv[1]')
  .replace('@@VH_GUID_3@@',vmId)+'\nreturn {initializeClosedWindowsAuthority,migrateRuntimeLedger,markWindowsSessionReady,windowsProofBootId,windowsRuntimeSession,controlWindowsRuntime,invalidateWindowsSession,consumeWindowsSubmission,recordWindowsSessionRetired};');
const gateSource=section(readSource('src/handoff.mjs.in'),'const gate=','// Delay only');
const biz=readSource('src/windows-business.mjs');
const worker=section(biz,'  function block(reason','  let resultRead')+
  section(biz,'      startup=(async()=>{','    },\n    status(){');
const ledger=readSource('deploy/windows-job-state.mjs.in');
const head=section(ledger,'function settled(','// SQLite may replay');
const readOps=section(ledger,"    if(operation==='runtime-handoff')","    if(operation==='runtime-fence'")+
  section(ledger,"    const proof=JSON.parse(read('security/g1.json').replace(/","      const request=db.prepare('SELECT * FROM consumed WHERE generation=?').get(current.generation);"); // the last if(auto-observe) closes below
const cases=['normal','retry','contended','lost','exit','timeout','malformed','fenced','bad-token',
 'bad-generation','corrupt','lost-late','lost-restart','accepted','execution','pending','unknown-cleanup',
 'upload','disk','guest','wrong-boot','stop-failed','release-race','disk-readback','stale-row','wrong-origin','clean-job','release-first','reset-first'];
const output=[];
for(const scenario of cases){
  const nodeRoot=fs.mkdtempSync(path.join(root,'case-'));
  fs.mkdirSync(path.join(nodeRoot,'state'));
  const spool=path.join(nodeRoot,'state','project-v2.sqlite');
  const db=new DatabaseSync(':memory:'),jobs=new DatabaseSync(path.join(nodeRoot,'state','jobs.sqlite')),uploads=new DatabaseSync(spool);
  jobs.exec("CREATE TABLE jobs(jobId,phase,facts,requestDigest,submitterSid,platform);CREATE TABLE active_slot(jobId);"+
    "CREATE TABLE execution_attempts(attemptId,jobId,binding);CREATE TABLE cleanup_intents(attemptId,cleanupOpId);"+
    "CREATE TABLE cleanup_receipts(cleanupOpId,receiptDigest,body);CREATE TABLE verdicts(jobId,verdict);"+
    "CREATE TABLE schema_version(singleton,purpose);INSERT INTO schema_version VALUES(1,'WINDOWS_DEV')");
  uploads.exec('CREATE TABLE uploads(id,job,sid,phase,meta,rd);CREATE TABLE parts(id);CREATE TABLE intents(id);CREATE TABLE outputs(job)');
  const binding={vmId,nodeId:randomUUID(),deploymentId:randomUUID()};
  const env=randomUUID(),bootId=randomUUID(),agent=randomUUID(),token=randomUUID().replaceAll('-','');
  const proof={VmId:vmId,G1:'PASS',SessionId:randomUUID().replaceAll('-',''),Admission:'CLOSED',
    Automatic:true,EnvironmentId:env.replaceAll('-',''),BootChallenge:randomUUID(),BootAtMs:Date.now(),
    BeforeProtector:{Sha256:'a'.repeat(64)},AfterProtector:{Sha256:'b'.repeat(64)},ParentSha256:'C'.repeat(64),
    Child:'fixture-child',Parent:'fixture-parent',ChildDiskId:randomUUID(),ChildFileId:'0x1234567890abcdef',AgentInstanceId:agent};
  proof.Guest={EnvironmentId:env,BootId:bootId,Challenge:proof.BootChallenge};
  const disk={Phase:'ACTIVE',SessionId:proof.SessionId,VmId:vmId,ParentSha256:proof.ParentSha256,
    FileId:proof.ChildFileId,VhdId:proof.ChildDiskId,EnvironmentId:proof.EnvironmentId,
    TrustDomain:'test',ReleaseSha256:'fixture',BudgetPin:'pin'};
  const pin=auth.initializeClosedWindowsAuthority(db,binding,sid,randomUUID(),proof);
  auth.migrateRuntimeLedger(db);
  db.prepare("INSERT INTO runtime_session VALUES(1,?,?,'OPEN',?)").run(proof.EnvironmentId,bootId,Date.now());
  const grantId=randomUUID();
  db.prepare("INSERT INTO grants VALUES(?,?,'windows-dev',?,?,1,NULL,NULL)").run(grantId,'d'.repeat(64),binding.deploymentId,sid);
  const request={...binding,scope:'windows-dev',generation:1,sessionId:proof.SessionId,bootId,grantId,grantDigest:'d'.repeat(64),
    requestId:randomUUID(),requestDigest:'e'.repeat(64),expires:Date.now()+60000};
  const upload=randomUUID();
  function accept(){auth.consumeWindowsSubmission(db,binding,sid,pin.dbId,request,Date.now(),upload)}
  let calls=0,writes=0,record='busy-unbound',clock=0;
  function spawnSync(_exe,args){
    assert.equal(args[1],'bind');calls++;
    if(scenario==='contended'||scenario==='retry'&&calls<3){clock+=800;return {status:0,stdout:'CONTENDED'}}
    if(scenario==='release-first'||scenario==='reset-first')
      auth.controlWindowsRuntime(db,pin,request,scenario==='release-first'?'RELEASE':'RESET');
    if(['accepted','execution'].includes(scenario))accept();
    if(['pending','execution','unknown-cleanup'].includes(scenario)){
      jobs.exec("INSERT INTO jobs(jobId,phase) VALUES('j','AWAIT_RESULT');INSERT INTO active_slot VALUES('j')");
      if(scenario!=='pending')jobs.exec("INSERT INTO execution_attempts(attemptId) VALUES('attempt')");
    }
    if(scenario==='unknown-cleanup')jobs.exec("UPDATE jobs SET phase='CLOSED',facts='{\"cleanup\":\"UNKNOWN\"}';DELETE FROM active_slot");
    if(scenario==='upload')uploads.prepare("INSERT INTO uploads VALUES('u',NULL,?,'OPEN','{}','d')").run(sid);
    if(['fenced','bad-token','bad-generation','corrupt'].includes(scenario)){
      record=scenario==='corrupt'?'corrupt':'conflicting';
      return {status:scenario==='fenced'?0:2,stdout:'FENCED'};
    }
    if(scenario==='exit')return {status:1,stdout:''};
    if(scenario==='timeout')return {status:null,error:Error('timeout')};
    if(scenario==='malformed')return {status:0,stdout:'???'};
    record='busy-bound';writes++;
    return {status:0,stdout:['normal','retry','clean-job'].includes(scenario)?'OK':''};
  }
  const {requireTurn}=factory({spawnSync,performance:{now:()=>clock},failure:code=>Object.assign(Error(code),{code})},
    gateSource+'\nreturn {requireTurn}');
  const installed={agentInstanceId:agent,handoffInvocation:token};
  const controller=factory({...auth,need,host:{db,pin},proof,binding,installed,token,requireTurn,persistent:true,
    root:nodeRoot,clientSid:sid,acceptanceRecord:null,acceptance:null,stopping:false,revokeStreams:()=>{},
    setInterval:()=>({unref(){}}),scheduler:{start:async()=>{}},projects:{bindBoot:id=>assert.equal(id,bootId)},
    WindowsStreamHost:class{async initialized(){}async close(){}},
    transport:{identity:async()=>({status:'PRESENT',meta:{bootId:scenario==='wrong-boot'?randomUUID():bootId}})},
    observe:()=>({state:scenario==='guest'?'UNAVAILABLE':'GUEST_AUTHENTICATED',agentInstanceId:agent,observedAt:Date.now()})},
    'let live,ready=false,failure=null,released=false,streams,closingTimer,startup;\n'+
    section(biz,'  const link=','  let released=')+worker+'\nreturn startup.then(()=>({live,ready,failure}))');
  const result=await controller;
  const current=()=>db.prepare('SELECT s.*,h.admission FROM host_state h JOIN session s ON h.generation=s.generation').get();
  const row=current();
  if(['normal','retry','clean-job'].includes(scenario)){
    assert(result.ready);accept();assert.throws(accept);assert.equal(db.prepare('SELECT count(*) n FROM consumed').get().n,1);
  }else assert(!result.ready);
  if(scenario==='disk')disk.FileId='0x9876543210abcdef';
  function query(operation){
    let value;
    const requested=operation==='runtime-handoff'?proof.EnvironmentId:proof.SessionId;
    const read=name=>JSON.stringify(name.endsWith('runtime.json')?disk:proof);
    factory({...auth,DatabaseSync,nodeRoot,path,spool,db,read,sid,pin,need,uuid,operation,binding,
      requested,digest,workspaceCleanupConfirmed,current:current(),console:{log:x=>{value=JSON.parse(x)}}},head+readOps+'\n}');
    assert(value);return value;
  }
  if(scenario==='clean-job'){
    const binding={bootId,jobId:upload},receipt={source:'WINDOWS_JOB_OBJECT',success:true,processesZero:true,
      protectedRootVerified:true,receiptVersion:2,workspaceRemoved:false,taskContentsCleared:true,workVolumeRetained:true,targetBinding:binding};
    jobs.prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?)').run(upload,'CLOSED',JSON.stringify({receiptDigest:digest(receipt)}),request.requestDigest,sid,'windows');
    jobs.prepare('INSERT INTO execution_attempts VALUES(?,?,?)').run('attempt',upload,JSON.stringify(binding));
    jobs.exec("INSERT INTO cleanup_intents VALUES('attempt','cleanup')");
    jobs.prepare('INSERT INTO cleanup_receipts VALUES(?,?,?)').run('cleanup',digest(receipt),JSON.stringify(receipt));
    jobs.prepare('INSERT INTO verdicts VALUES(?,?)').run(upload,'PASSED');
    uploads.prepare('INSERT INTO uploads VALUES(?,?,?,?,?,?)').run(upload,upload,sid,'RELEASED',JSON.stringify({reason:'DELIVERED',boot:bootId}),request.requestDigest);
    query('auto-release');
  }
  if(scenario==='stale-row'&&db.prepare("SELECT 1 FROM sqlite_schema WHERE name='runtime_bind_failure'").get())
    db.exec('UPDATE runtime_bind_failure SET generation=1,sessionId=upper(sessionId)||1');
  let releaseError;
  if(scenario==='release-race'){
    try{const r=query('auto-release');assert.equal(r.bindFailure.reason,'HANDOFF_UNKNOWN')}
    catch(e){if(e.code!=='WINDOWS_RUNTIME_ACTION')throw e;releaseError=e.code;}
  }
  const observed=query('auto-observe'),handoff=query('runtime-handoff');
  if(['normal','retry'].includes(scenario)){
    assert.equal(calls,scenario==='normal'?1:3);assert.equal(writes,1);assert.equal(row.admission,'WINDOWS_DEV');
  }
  if(scenario==='clean-job'){assert.equal(observed.recoverable,true);assert.equal(observed.jobs,1)}
  const action=auth.windowsRuntimeSession(db,1).action;
  output.push({scenario,token,proof,disk,calls,writes,record,session:row.state,admission:row.admission,
    accepted:db.prepare('SELECT count(*) n FROM consumed').get().n,action,ready:result.ready,
    controllerError:result.failure,releaseError,observed,handoff});
  if(['contended','clean-job'].includes(scenario)){
    assert.equal(calls,scenario==='contended'?3:1);assert.equal(action,'RELEASE');assert.equal(observed.recoverable,true);
    auth.invalidateWindowsSession(db,pin,result.live);auth.recordWindowsSessionRetired(db,pin,result.live);
    assert.equal(current().state,'RETIRED');
    output.at(-1).postRetirement=current().state;
  }
  jobs.close();uploads.close();db.close();
}
fs.writeFileSync(process.argv[2],JSON.stringify(output,null,2));
console.log('PASS',output.length,'controller / SQLite cases');
