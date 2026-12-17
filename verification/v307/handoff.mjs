// Host-only tests. Supply a LAB build, never point at a provisioned gate.
// All cases use fresh per-case files and a synthetic service identity.
import fs from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';

const lab=fs.mkdtempSync(path.join(os.tmpdir(),'vh307-handoff-'));
const binary=path.resolve(process.argv[2]);
const me=String(process.pid),linux='linux',windows='windows';
const eq=assert.equal;
const GiB=2**30;
let exe,dir,group=0;
const disk=x=>path.join(dir,x+'.vh');
function options(actor,{free=24,commit=25,space=300,boot='testboot',crash=''}={}){
  return {windowsHide:true,timeout:10000,encoding:'utf8',env:{
    SystemRoot:process.env.SystemRoot,LAB_ACTOR:actor,LAB_FREE:String(Math.round(free*GiB)),
    LAB_COMMIT:String(Math.round(commit*GiB)),LAB_DISK:String(Math.round(space*GiB)),
    LAB_BOOT:boot,LAB_CRASH:crash}};
}
function gate(role,op,token='-',link='-',o={},actor=role,pid=me){
  const x=spawnSync(exe,[role,op,token,link,pid],options(actor,o));
  if(x.status===27||x.status===28)return x.status;
  assert([0,2].includes(x.status),String(x.error??x.stderr));
  return x.stdout.trim();
}
function system(role,op,key,opts){return gate(role,op,key,'-',opts,'system')}
function fresh(){
  dir=path.join(lab,String(++group));fs.mkdirSync(dir);
  exe=path.join(dir,'Lab.exe');fs.copyFileSync(binary,exe);
  for(const name of ['gate',linux,windows])fs.writeFileSync(disk(name),'',{flag:'wx'});
  eq(gate(linux,'init','11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222',{},'system'),'OK');
}
function reserve(r,key,opts){
  return r===linux?gate(r,'reserve',key,key==='L2'?'2':'1',opts):system(r,'reserve',key,opts)
}
function busy(r,key,opts){
  eq(reserve(r,key,opts),'OK');
  if(r===windows)eq(gate(r,'bind',key,'1.session'),'OK');
}
function turn(r,op,key,o){return gate(r,op,key,r===linux?'1':'1.session',o)}
function retire(r,key){
  eq(turn(r,'closing',key),'OK');
  if(r===linux)eq(turn(r,'stop',key),'OK');
  eq(system(r,'off',key),'OK');
}
// A stopped service and SYSTEM authority alone never settle a Linux BUSY turn.
fresh();
eq(reserve(linux,'owner'),'OK');
eq(system(linux,'off','owner'),'FENCED');
eq(system(linux,'stop','owner'),'FENCED');
eq(turn(linux,'stop','wrong'),'FENCED');
eq(turn(linux,'closing','owner'),'OK');
eq(system(linux,'off','owner'),'FENCED');
eq(turn(linux,'stop','owner'),'OK');
eq(system(linux,'off','owner'),'OK');
console.log('PASS Linux busy/closing cannot skip writer stop, then SYSTEM off');
for(const role of [linux,windows]){
  const peer=role===linux?windows:linux;
  fresh();
  // No overlap threshold while peer is OFF. The actual adapter/G1 still applies its own checks.
  busy(role,'first',{free:10.13,commit:10.04});
  eq(reserve(peer,'second'),'WAIT');
  eq(turn(role,'check','first'),'OK');
  eq(turn(role,'idle','first'),'OK');
  eq(reserve(peer,'second',{free:20,commit:4}),'CAPACITY');
  eq(reserve(peer,'second',{space:59}),'CAPACITY');
  eq(reserve(peer,'second',{free:9.99}),'CAPACITY');
  busy(peer,'second',{free:14.26,commit:14.35});
  eq(turn(role,'enter','first'),'WAIT');
  eq(turn(peer,'check','second',{free:5.1,commit:5.1}),'OK');
  eq(turn(peer,'check','second',{free:4.9}),'CAPACITY');
  eq(turn(peer,'check','wrong'),'FENCED');
  eq(gate(peer,'check','second','stale'),'FENCED');
  eq(gate(peer,'check','second',peer===linux?'1':'1.session',{},peer,'2147483647'),'FENCED');
  eq(turn(peer,'check','second',{boot:'new'}),'FENCED');
  eq(turn(role,'closing','first'),'OK');
  eq(turn(peer,'check','second'),'WAIT');
  if(role===linux)eq(turn(role,'stop','first'),'OK');
  eq(system(role,'off','first'),'OK');
  eq(turn(peer,'check','second'),'OK');
  eq(turn(peer,'idle','second'),'OK');
  eq(turn(peer,'enter','second'),'OK');
  retire(peer,'second');
  console.log('PASS',role,'->',peer,'cold, hot, late request, gate ownership, retirement race, wrong boot and capacity');
}
fresh();busy(linux,'L');eq(turn(linux,'idle','L'),'OK');
eq(gate(windows,'serial'),'WAIT');
eq(gate(windows,'probe'),'OK');
for(const free of [10.13,10.24,13.99])eq(reserve(windows,'W',{free,commit:16}),'CAPACITY');
retire(linux,'L');
busy(windows,'W',{free:10.13,commit:10.04});
eq(turn(windows,'idle','W'),'OK');
busy(linux,'L2',{free:10.13,commit:10.04});
const verify=system(linux,'power','L2').split(':');
eq(verify[0],'VERIFY');
eq(gate(linux,'power','L2','verified.'+verify[2],{free:9.8},'system'),'CAPACITY');
eq(gate(linux,'power','L2','verified.'+verify[2],{free:10.13,commit:10.04},'system'),'OK');
console.log('PASS low memory falls back to original Windows single; both sample bands; Linux power recheck');
fresh();
const reboot={boot:'new'};
eq(reserve(linux,'unverified',reboot),'REBOOT');
const attest=system(linux,'boot','-',reboot).split(':');
eq(attest[0],'RECHECK');eq(gate(linux,'boot','-',attest[3],reboot,'system'),'OK');
eq(reserve(linux,'renewed',reboot),'OK');
fresh();
eq(gate(windows,'reserve','bad','-',{},linux),'FENCED');
eq(gate(linux,'reserve','bad','-',{},'user'),'FENCED');
eq(gate(linux,'kill'),27);eq(reserve(windows,'new'),'OK');
eq(system(windows,'cancel','new'),'OK');
eq(gate(linux,'probe'),'OK');
eq(reserve(linux,'held'),'OK');
eq(gate(linux,'check','held','1',{},linux,'2147483647'),'FENCED');
eq(reserve(windows,'next'),'WAIT');
eq(turn(linux,'block','held'),'OK');eq(reserve(windows,'next'),'FENCED');
fresh();eq(gate(linux,'reserve','torn','1',{crash:'between'}),28);
eq(reserve(windows,'next'),'FENCED');
for(const attack of ['missing','truncated','stale','corrupt-head','hardlink']){
  fresh();
  const previous=fs.readFileSync(disk(linux));
  busy(linux,'before');
  if(attack==='missing')fs.unlinkSync(disk(linux));
  if(attack==='truncated')fs.truncateSync(disk(linux),9);
  if(attack==='stale')fs.writeFileSync(disk(linux),previous);
  if(attack==='corrupt-head')fs.writeFileSync(disk('gate'),'damaged');
  if(attack==='hardlink')fs.linkSync(disk(linux),path.join(dir,'another'));
  eq(reserve(windows,'new'),'FENCED',attack);
}
console.log('PASS service role separation (simulated), process loss inside lock, owner death, torn update, damaged and stale records');
async function compete(inputs){
  const results=await Promise.all(inputs.map(async ([role,op,token,actor])=>{
    const c=spawn(exe,[role,op,token,role===linux?'1':'-',me],options(actor??role));
    let out='';c.stdout.on('data',b=>out+=b);await once(c,'close');return out.trim();
  }));
  return results;
}
for(const label of ['one harness, two sessions','AGY and Codex','MCP + CLI + four sessions']){
  fresh();
  const count=label.includes('CLI')?6:2;
  const results=await compete(Array.from({length:count},(_,i)=>i%2?
    [linux,'reserve','l'+i]:[windows,'reserve','w'+i,'system']));
  eq(results.filter(x=>x==='OK').length,1);
  eq([linux,windows].filter(r=>gate(r,'view')==='BUSY').length,1);
  console.log('PASS concurrent',label,results);
}
fresh();busy(linux,'hot');eq(turn(linux,'idle','hot'),'OK');
eq((await compete([[linux,'enter','hot'],[windows,'reserve','cold','system']])).filter(x=>x==='OK').length,1);
fresh();busy(linux,'current');
const mix=await compete([[linux,'idle','current'],[windows,'reserve','other','system']]);
eq(mix[0],'OK');assert(['WAIT','OK'].includes(mix[1]));
eq(gate(linux,'view'),'IDLE');
console.log('PASS hot/cold race and simultaneous delivery/admission');

const helper=path.join(lab,'handoff.mjs');
const source=fs.readFileSync('linux/image/Controller/src/handoff.mjs.in','utf8');
// Only Linux has detached, archived input associations.
const common=body=>body.split('// Only current-boot releases')[0];
for(const p of ['windows/image','client/image'])eq(common(fs.readFileSync(p+'/src/handoff.mjs.in','utf8')),common(source));
fs.writeFileSync(helper,source);
fs.writeFileSync(path.join(lab,'local-protocol.mjs'),"export const failure=code=>Object.assign(Error(code),{code});");
const {delivered,waitTurn}=await import(pathToFileURL(helper));
const db=new DatabaseSync(':memory:');
db.exec('CREATE TABLE uploads(job,phase,meta,sid)');
const facts={jobId:'j',disputed:false,phase:'CLOSED',cleanup:'CONFIRMED',verdict:'PASSED'};
const receipt={success:true,processesZero:true,protectedRootVerified:true,targetBinding:{jobId:'j'}};
const projects={db,boot:'boot',session:'s',sid:'a',busy:()=>false,store:{get:()=>({job:facts,receipt})}};
const view={slot:null,queued:[],node:{power:'RUNNING',eligibility:'CLOSED',agentHealth:'HEALTHY'}};
const row=(phase,reason,boot='boot')=>db.prepare('INSERT INTO uploads VALUES(?,?,?,?)').run('j',phase,JSON.stringify({session:'s',boot,reason}),'a');
for(const [phase,reason,allowed] of [['OPEN','DELIVERED',false],['RELEASED','EXPIRED',false],
  ['RELEASED','ABANDONED',false],['RELEASED','DELIVERED',true],['RELEASED','NOT_STARTED',true]]){
  db.exec('DELETE FROM uploads');row(phase,reason);
  if(reason==='NOT_STARTED')Object.assign(facts,{execution:'NOT_STARTED',cleanup:'NOT_REQUIRED',verdict:'CANCELLED'});
  eq(delivered(projects,view),allowed);
  if(allowed){
    const original={...facts};
    for(const update of [{disputed:true},{phase:'QUEUED'},{cleanup:'UNKNOWN'},{verdict:'INDETERMINATE'}]){
      Object.assign(facts,update);eq(delivered(projects,view),false);Object.assign(facts,original);
    }
  }
}
for(const v of [{slot:{}},{queued:['q']},{node:{...view.node,eligibility:'QUARANTINED'}}])
  eq(delivered(projects,{...view,...v}),false);
row('RELEASED','DELIVERED','other');eq(delivered(projects,view),false);db.close();
let clock=0,checks=0;
const io={now:()=>clock,sleep:async ms=>clock+=ms,test:()=>clock<105000?'CAPACITY':'OK'};
await waitTurn('windows',120000,null,()=>checks++,'probe',io);
assert(clock>=105000 && checks<42);
await assert.rejects(waitTurn('windows',clock+1000,null,null,'probe',{...io,test:()=> 'WAIT'}),
  e=>e.diagnostic.admission==='NOT_SENT'&&e.diagnostic.continueSameKey);
const controller=new AbortController();
await assert.rejects(waitTurn('linux',clock+5000,controller.signal,null,'probe',
  {...io,test:()=> 'WAIT',sleep:async()=>controller.abort()}),{name:'AbortError'});
await assert.rejects(waitTurn('linux',clock+5000,null,()=>{throw Error('REVOKED')},'probe',io),/REVOKED/);
console.log('PASS delivery reasons, empty/active slot, queue, stale boot, bounded wait, revoke, cancellation, continuation',checks);
