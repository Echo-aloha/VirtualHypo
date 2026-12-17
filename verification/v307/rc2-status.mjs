// Local, disposable authority and job databases only. No site binding.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {inspect} from '../../owner/Status.mjs';
const [lab,mode]=process.argv.slice(2);
assert(path.basename(lab).startsWith('rc2-'));
const site={windowsData:path.join(lab,'win'),linuxData:path.join(lab,'lin'),
  windowsStatus:path.join(lab,'last.json'),windowsVm:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'};
const current=()=>inspect(site,true);
const save=(p,v)=>fs.writeFileSync(p,JSON.stringify(v));
const runtime=path.join(site.windowsData,'security/automatic/runtime.json');
const authority=path.join(site.windowsData,'security/ledger/authority.sqlite');
function db(p,sql){
  fs.mkdirSync(path.dirname(p),{recursive:true});
  const conn=new DatabaseSync(p);
  try{conn.exec(sql)}finally{conn.close()}
}
const sql=(file,statement)=>db(path.join(site.windowsData,'state',file+'.sqlite'),statement);
if(mode==='init'){
  for(const root of [site.windowsData,site.linuxData]){
    db(path.join(root,'state/jobs.sqlite'),"CREATE TABLE node_state(singleton,eligibility,power);INSERT INTO node_state VALUES(1,'CLOSED','OFF');CREATE TABLE jobs(phase);CREATE TABLE active_slot(k)");
    db(path.join(root,'state/project-v2.sqlite'),'CREATE TABLE uploads(phase,meta)');
  }
  db(path.join(site.linuxData,'state/authority.sqlite'),"CREATE TABLE authority(k,epoch,pending,stable);INSERT INTO authority VALUES(1,42,NULL,'{\"data\":{\"controllerEpoch\":42}}')");
  db(authority,"CREATE TABLE host_state(generation,admission);INSERT INTO host_state VALUES(7,'CLOSED');CREATE TABLE session(generation,state,sessionId);INSERT INTO session VALUES(7,'RETIRED','11111111111111111111111111111111');CREATE TABLE consumed(generation);INSERT INTO consumed VALUES(7)");
  fs.mkdirSync(path.dirname(runtime),{recursive:true});
  save(runtime,{Phase:'REUSABLE',SessionId:null,EnvironmentId:'2'.repeat(32),VmId:site.windowsVm,FileId:'0x1234567890abcdef',VhdId:'33333333-3333-4333-8333-333333333333'});
  const disk=JSON.parse(fs.readFileSync(runtime));
  const prior={Phase:'RECOVERED',Generation:7,SessionId:'1'.repeat(32),Invocation:'4'.repeat(32),
    EnvironmentId:disk.EnvironmentId,RuntimeFileId:disk.FileId,RuntimeVhdId:disk.VhdId,
    Power:'Off',Controller:'Stopped',Adapter:'Stopped',PersistentRuntime:true,VmId:site.windowsVm,
    G1:'PASS',G3:'PASS',JobId:'55555555-5555-4555-8555-555555555555',Verdict:'PASSED',Dispatchable:false,
    RequestedAt:new Date(Date.now()-240000).toISOString(),ObservedAt:new Date(Date.now()-60000).toISOString()};
  save(site.windowsStatus,prior);
  const states=[current()];
  save(site.windowsStatus,{Phase:'CAPACITY_WAIT',Power:'Off',Reason:'HANDOFF_CAPACITY',Dispatchable:false});
  states.push(current());save(site.windowsStatus,prior);states.push(current());
  assert.deepEqual(states,['STOPPED','RECOVERY_REQUIRED','STOPPED']);console.log(states.join(' -> '));
}else if(mode==='negative'){
  const v=JSON.parse(fs.readFileSync(site.windowsStatus)),disk=JSON.parse(fs.readFileSync(runtime));
  assert.equal(current(),'STOPPED');
  const demand=fs.readFileSync(new URL('../../windows/image/src/windows-demand.mjs.in',import.meta.url),'utf8');
  const wake=runInNewContext(demand.slice(demand.indexOf('export async function wakeWindows')).replace('export ','')+'\nwakeWindows',
    {failure:code=>Object.assign(Error(code),{code}),requireOwnerEnabled:()=>{}});
  const ready={platform:'windows',scope:'windows-dev',identity:'OS_PIPE',dispatchable:false,
    acceptsDevelopmentJobs:true,taskGrant:{sessionId:'f'.repeat(32),generation:8},project:{version:2}};
  let starts=0,ms=0;
  const io={direct:true,now:()=>ms,pause:async n=>{ms+=n},start:async()=>{starts++},
    lifecycle:async()=>starts?{...v,Phase:'READY',Invocation:'9'.repeat(32),SessionId:'f'.repeat(32),Generation:8}:v};
  assert.equal(await wake(async()=>ready,io),ready);assert.equal(starts,1);
  await assert.rejects(wake(assert.fail,{...io,lifecycle:async()=>({...v,Retirement:null})}),{code:'WINDOWS_LIFECYCLE_FENCED'});
  assert.equal(starts,1);
  console.log('PASS new cold submission after repeated capacity waits, one wake and grant; missing proof denied');
  for(const patch of [{Phase:'BLOCKED'},{Phase:'RECOVERY_PENDING'},{Phase:'RECOVERING'},
      {Phase:'BOOTING'},{Reason:'other'},{Power:'Running'},{Dispatchable:true},{Retirement:null}]){
    save(site.windowsStatus,{...v,...patch});assert.notEqual(current(),'STOPPED');
  }
  for(const patch of [{Generation:6},{SessionId:'6'.repeat(32)},{G3:'UNKNOWN'},{G1:'FAILED'},
      {RuntimeFileId:'old'},{RuntimeVhdId:'bad'},{EnvironmentId:'other'},{Phase:'BLOCKED'}]){
    save(site.windowsStatus,{...v,Retirement:{...v.Retirement,...patch}});assert.notEqual(current(),'STOPPED');
  }
  save(site.windowsStatus,v);
  for(const patch of [{Phase:'ACTIVE'},{FileId:'other'},{VhdId:'other'},{SessionId:'1'.repeat(32)}]){
    save(runtime,{...disk,...patch});assert.notEqual(current(),'STOPPED');
  }
  save(runtime,disk);
  for(const [table,field,old,value] of [['session','state','RETIRED','INVALIDATED'],['session','sessionId','1'.repeat(32),'6'.repeat(32)],['host_state','admission','CLOSED','OPEN']]){
    db(authority,"UPDATE "+table+" SET "+field+"='"+value+"'");assert.notEqual(current(),'STOPPED');
    db(authority,"UPDATE "+table+" SET "+field+"='"+old+"'");
  }
  for(const [file,table,row] of [['jobs','jobs',"'QUEUED'"],['jobs','active_slot','1'],['project-v2','uploads',"'OPEN','{}'"]]){
    sql(file,'INSERT INTO '+table+' VALUES('+row+')');assert.notEqual(current(),'STOPPED');sql(file,'DELETE FROM '+table);
  }
  assert.equal(current(),'STOPPED');
  console.log('PASS inconsistent phase, identity, generation, disk, guard, slot, upload and ledger rejected');
}else console.log(current());
