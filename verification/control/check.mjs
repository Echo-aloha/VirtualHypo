// Use disposable rendered modules. A relative Program Files binding exists only in the test assembly.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';
import {inspect} from './Status.mjs';
const report=[];
const out=path.resolve(process.env.VH_OUT??process.cwd(),'proof.json');
const lab=fs.realpathSync(fs.mkdtempSync(path.join(process.env.VH_BUILD??process.cwd(),'owner-')));
fs.mkdirSync(path.join(lab,'test-output','B1-verify'),{recursive:true});
process.chdir(path.join(lab,'test-output','B1-verify'));
const root=path.join(lab,'area'),other=path.join(lab,'other');
const file='VirtualHypoV3-Owner/control.json';
fs.mkdirSync(path.dirname(file));
function policy(enabled,area=root,exclude=['a/Private']){
  const p={version:1,enabled,root:area,exclude,revision:randomUUID().replaceAll('-','')};
  fs.writeFileSync(file,JSON.stringify(p));
  return p;
}
for(const name of ['a','a/private','a/.SSH/dir','b']){
  const dir=path.join(root,name);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'main.js'),'ok');
}
fs.mkdirSync(other);fs.writeFileSync(path.join(other,'main.js'),'not in scope');
process.env.VH3_WORKSPACE_ROOT=other;
async function capture(role){
  const base='./'+role+'/src/';
  const {captureProject,uploadProject}=await import(base+'project-client.mjs');
  const {ownerEnabled}=await import(base+'service-config.mjs');
  const {call,submit}=await import(base+'access.mjs');
  const platform=role==='windows'?'windows':'linux';
  process.env.VH3_SCOPE=platform+'-dev';
  const input={source:path.join(root,'a'),project:true,platform,language:'node',resourceProfile:'dev',
    entrypoint:'main.js',idempotencyKey:'owner-test'};
  policy(true);
  const [a,b]=await Promise.all([captureProject(input),captureProject({...input,source:path.join(root,'b')})]);
  assert.equal(a.descriptor.count,1);
  assert.deepEqual(a.descriptor,b.descriptor);
  await assert.rejects(captureProject({...input,source:other}),/OUTSIDE_WORKSPACE/);
  await assert.rejects(captureProject({...input,source:root}),/OUTSIDE_WORKSPACE/);
  await assert.rejects(captureProject({...input,source:path.join(root,'a','.SSH','dir')}),/UNSAFE_SOURCE_ROOT/);
  await assert.rejects(captureProject({...input,source:path.join(root,'a','private')}),/OWNER_EXCLUDED/);
  await assert.rejects(captureProject({...input,include:['main.js','private/main.js']}),/OWNER_EXCLUDED/);
  const changed=policy(true,other);
  const nested=path.join(other,'nested');
  fs.mkdirSync(nested,{recursive:true});
  fs.writeFileSync(path.join(nested,'main.js'),'ok');
  assert.equal((await captureProject({...input,source:nested})).descriptor.count,1);
  await assert.rejects(captureProject(input),/OUTSIDE_WORKSPACE/);
  policy(true);
  let sent=0;
  await assert.rejects(uploadProject(input,async()=>{sent++;},async()=>{policy(false);}),/OWNER_DISABLED/);
  assert.equal(sent,0);
  const demand=await import(base+(platform==='windows'?'windows-demand':'dev-demand')+'.mjs');
  const io={start:async()=>{sent++},query:async()=>({state:1,exit:0}),lifecycle:async()=>null};
  await assert.rejects(platform==='windows'?demand.wakeWindows(async()=>null,io):
    demand.wake('linux','submit',async()=>null,io),/OWNER_DISABLED/);
  assert.equal(sent,0);
  if(platform==='windows')await assert.rejects((await import(base+'access.mjs')).windowsSessionControl('prepare'),/OWNER_DISABLED/);
  await assert.rejects(submit(input),/OWNER_DISABLED/);
  assert.equal((await call(platform,'nodeStatus')).acceptsDevelopmentJobs,false);
  assert.equal((await import(base+'service-config.mjs?restart')).ownerEnabled(),false);
  fs.writeFileSync(file,'{');
  assert.equal(ownerEnabled(),false);
  fs.writeFileSync(file,JSON.stringify({...changed,exclude:['../escape']}));
  assert.equal(ownerEnabled(),false);
  fs.unlinkSync(file);
  await assert.rejects(captureProject(input),/OWNER_CONTROL_UNAVAILABLE/);
  policy(true);
  assert.equal((await captureProject(input)).descriptor.count,1);
  report.push(role+' capture, exclusions, revocation, restart, re-enable');
}
async function cancel(role){
  const f=await import('./'+role+'/test/b1-fixture.mjs');
  const {Scheduler}=await import('./'+role+'/src/scheduler.mjs');
  const {ownerEnabled}=await import('./'+role+'/src/service-config.mjs');
  const options=f.initialize(fs.mkdtempSync(path.resolve('run-')),role);
  const store=f.connect(f.restart(options,options.checkpoint));
  const peer=f.peer(),ops=[];
  let cancelled=false,err;
  const rpc=async(op,q)=>{
    ops.push(op);
    if(op==='hello')return peer;
    if(op==='run')return {status:'ACCEPTED'};
    if(op==='cancel'){cancelled=true;return {status:'ACCEPTED'};}
    if(op==='queryResult')return cancelled?{status:'PRESENT',body:f.result(q.binding,{execution:'CANCELLED',exitCode:null,reason:'CANCEL'})}:{status:'IN_PROGRESS'};
    if(op==='ackArtifacts')return {status:'STORED'};
    if(op==='finalize')return {status:'PRESENT',body:f.receipt(q.binding,{...q,attemptId:q.binding.attemptId})};
    throw Error(op);
  };
  const sched=new Scheduler(store,rpc,undefined,ownerEnabled);
  const until=async fn=>{for(let i=0;i<100;i++){if(err)throw err;if(fn())return;await wait(20);}throw Error(ops.join(',')+' '+JSON.stringify(store.inspect().active));};
  try{
    policy(true);await sched.start(e=>{err=e;});
    const first=f.submit(store,'first',role);
    const second=f.submit(store,'second',role);
    sched.wake();await until(()=>ops.includes('run'));
    policy(false);const discarded=[];
    sched.cancelForOwner(f.alice,id=>discarded.push(id));
    sched.cancelForOwner(f.alice,id=>discarded.push(id));
    await until(()=>!store.inspect().slot);
    const closed=store.get(f.alice,first);
    assert.equal(closed.job.verdict,'CANCELLED');
    assert.equal(closed.receipt.success,true);
    assert.deepEqual(discarded,[second]);
    assert.equal(store.get(f.alice,second).job.cleanup,'NOT_REQUIRED');
    assert.deepEqual(ops.filter(x=>['run','cancel','ackArtifacts','finalize'].includes(x)),['run','cancel','ackArtifacts','finalize']);
    policy(true);sched.wake();await wait(80);
    assert.equal(ops.filter(x=>x==='run').length,1);
    const {provision,ProjectStore}=await import('./'+role+'/src/project-store.mjs');
    const file=path.join(lab,role+'-uploads.sqlite');
    provision(file);
    const uploads=new ProjectStore(file,{lookup(){return null}},'test');
    try{
      for(const key of ['partial','proof']){
        uploads.run("INSERT INTO uploads VALUES(?,?,?,?,?,?,0,NULL,'OPEN')",key,'test',key,'digest',
          JSON.stringify({session:uploads.session,releaseVersion:2}),Date.now()+500000);
      }
      uploads.run("INSERT INTO intents VALUES('proof',1,'evidence')");
      if(role==='linux')uploads.sweep(undefined,true);else uploads.sweep(true);
      assert.equal(uploads.one("SELECT count(*) n FROM uploads").n,1);
      assert.equal(uploads.one("SELECT id FROM uploads").id,'proof');
    }finally{uploads.close();}
    report.push(role+' scheduler cancellation, receipt, no replay');
  }finally{await sched.stop();store.close();}
}
function status(){
  const win=path.join(lab,'w'),lin=path.join(lab,'linux');
  const site={windowsData:win,linuxData:lin,windowsStatus:path.join(win,'last.json')};
  function db(name,sql){
    fs.mkdirSync(path.dirname(name),{recursive:true});
    const d=new DatabaseSync(name);try{d.exec(sql);}finally{d.close();}
  }
  for(const dir of [win,lin]){
    db(path.join(dir,'state/jobs.sqlite'),"CREATE TABLE node_state(singleton,eligibility,power);INSERT INTO node_state VALUES(1,'CLOSED','OFF');CREATE TABLE jobs(phase);CREATE TABLE active_slot(k);");
    db(path.join(dir,'state/project-v2.sqlite'),"CREATE TABLE uploads(phase,meta)");
  }
  db(path.join(win,'security/ledger/authority.sqlite'),"CREATE TABLE host_state(generation,admission);INSERT INTO host_state VALUES(3,'CLOSED');CREATE TABLE session(generation,state);INSERT INTO session VALUES(3,'RETIRED')");
  db(path.join(lin,'state/authority.sqlite'),"CREATE TABLE linux_recovery_reservation(released);CREATE TABLE authority(k,epoch,pending,stable);INSERT INTO authority VALUES(1,2,NULL,'{\"data\":{\"controllerEpoch\":2}}')");
  fs.mkdirSync(path.join(win,'security/automatic'));
  fs.writeFileSync(path.join(win,'security/automatic/runtime.json'),'{"Phase":"REUSABLE"}');
  fs.writeFileSync(site.windowsStatus,JSON.stringify({Generation:3,Phase:'RECOVERED',Power:'Off',G1:'PASS',G3:'PASS',Verdict:'PASSED',Dispatchable:false}));
  assert.equal(inspect(site,true),'STOPPED');
  const jobs=path.join(lin,'state/jobs.sqlite');
  db(jobs,"INSERT INTO jobs VALUES('AWAIT_RESULT')");
  assert.equal(inspect(site,false),'CANCELLING');
  assert.equal(inspect(site,true),'RECOVERY_REQUIRED');
  db(jobs,"UPDATE jobs SET phase='CLEAN_INTENT'");
  assert.equal(inspect(site,false),'DRAINING');
  db(jobs,"UPDATE jobs SET phase='CLOSED';UPDATE node_state SET eligibility='QUARANTINED'");
  assert.equal(inspect(site,true),'RECOVERY_REQUIRED');
  report.push('stop proof and quarantine');
}
try{
  for(const role of ['linux','windows','client'])await capture(role);
  for(const role of ['linux','windows'])await cancel(role);
  status();
  console.log(report);
}catch(error){console.error(error.stack);process.exitCode=1;}
finally{fs.writeFileSync(out,JSON.stringify(report));}
