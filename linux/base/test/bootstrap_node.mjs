// Offline test. launch-window.mjs and observations.txt are extracted by the snapshot builder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID as id} from 'node:crypto';
import {auditWindow} from './launch-window.mjs';
import {ProjectStore,provision} from '../src/project-store.mjs';
import {deliveryAck} from '../src/project-client.mjs';
import {requestFor,B} from '../src/project-model.mjs';
import {digest,canonical} from '../src/task-model.mjs';
import {hash} from '../src/request.mjs';

const start=performance.now();
const rows=fs.readFileSync(new URL('./observations.txt',import.meta.url),'utf8').trim().split(/\r?\n/);
const byTag=t=>rows.filter(x=>x.includes(' '+t+' ')).map(x=>
  Object.fromEntries(x.split(' ').slice(2).map(v=>v.split('='))));
const accepted=byTag('ACCEPTED'), launches=byTag('LAUNCH'), clean=byTag('CLEAN');
assert.deepEqual([accepted.length,launches.length,clean.length],[6,19,6]);
const expected=accepted.map(({job,attempt,id:request,epoch})=>{
  const {op,sha:receipt}=clean.find(x=>x.attempt===attempt);
  return {job,attempt,request,epoch:Number(epoch),op,receipt,launch:launches.find(x=>x.attempt===attempt).digest};
});
const old=new Map(launches.filter(x=>!expected.some(e=>e.attempt===x.attempt)).map(x=>[x.attempt,x.digest]));
const audit=r=>auditWindow(r,expected,old);
const summary=audit(rows);
assert.deepEqual(summary,{accepted:6,starts:6,historical:13,repeated:0,cleaned:6});
const line=t=>rows.find(x=>x.includes(' '+t+' ')&&x.includes(expected[0].attempt));
const launch=line('LAUNCH');
assert.equal(audit([...rows,launch,rows[0]]).repeated,2);
const bad=[
  [...rows,launch.replace('starts=1','starts=0')],
  [...rows,launch.replace('starts=1','starts=1 starts=1')],
  [...rows,line('CLEAN').replace(expected[0].op,id())],
  [launch,...rows],
  rows.map(x=>x===line('ACCEPTED')?x.replace(expected[0].job,id()):x),
  rows.filter(x=>x!==launch), rows.filter(x=>x!==line('CLEAN')),
  [...rows,line('ACCEPTED')], [...rows,line('CLEAN')],
  [...rows,launch.replace('starts=1','starts=2')],
  [...rows,launch.replace(expected[0].launch,'0'.repeat(64))],
  [...rows,rows[0].replace(/digest=.*/,'digest='+'0'.repeat(64))],
  [...rows,launch.replace(expected[0].attempt,id())],
  rows.map(x=>x===line('CLEAN')?x.replace(expected[0].receipt,'1'.repeat(64)):x),
  rows.map(x=>x===line('ACCEPTED')?x.replace(expected[0].request,id()):x)
];
for(const broken of bad)assert.throws(()=>audit(broken));
const dir=process.env.VH_BUILD,file=path.join(dir,'isolated.db'),sid='fixture';
const jobId=id(),attemptId=id(),cleanupOpId=id(),key=id();
const content=Buffer.alloc(96000,32),header=Buffer.from(canonical([{path:'main.py',size:content.length,sha256:hash(content)}]));
const data=Buffer.concat([Buffer.alloc(4),header,content]);data.writeUInt32BE(header.length);
const task={entrypoint:'main.py',platform:'linux',idempotencyKey:key,artifacts:['saved.txt']};
const project={size:data.length,count:1,sha256:hash(data)};
const {requestDigest}=requestFor(task,project);
const binding={jobId,attemptId,requestDigest};
const f={path:'saved.txt',size:content.length,sha256:hash(content),external:true};
const result={targetBinding:binding,files:[f],execution:'SUCCEEDED',exitCode:0};
const manifestDigest=digest([{path:f.path,size:f.size,sha256:f.sha256,status:'VERIFIED'}]);
const receipt={targetBinding:binding,cleanupOpId,manifestDigest,source:'LINUX_CGROUP_V2',resultDigest:digest(result),success:true,
  processesZero:true,workspaceRemoved:true,protectedRootVerified:true};
const job={jobId,attemptId,requestDigest,cleanupOpId,manifestDigest,cancel:'NONE',phase:'CLOSED',cleanup:'CONFIRMED',
  verdict:'PASSED',artifacts:'VERIFIED',resultDigest:digest(result),receiptDigest:digest(receipt)};
const view={node:{eligibility:'READY'},queued:[],slot:null};
let bound=false;
const store={get:()=>({job,result,receipt}),inspect:()=>view,lookup:()=>bound?jobId:null};
provision(file);
let db=new ProjectStore(file,store,sid);
const local=q=>db.local(q,true);
const begin={action:'begin',project,task};
// A dev task has 32 MiB of scratch. The host requires 128 MiB available before transfer.
// Test the refusal, then seed a completed transfer in this isolated test database.
assert.throws(()=>local(begin),/SPOOL_SPACE/);
const uploadId=id(),outId=digest([binding,f]);
db.run("INSERT INTO uploads VALUES(?,?,?,?,?,?,?,?,?)",uploadId,sid,key,requestDigest,
  canonical({...begin,releaseVersion:1}),Date.now()+60000,data.length,jobId,'GUEST_SEALED');
db.insertParts(uploadId,0,data,B.local);
db.run('INSERT INTO outputs VALUES(?,?,?,?,?,?,1)',outId,jobId,f.path,f.size,f.sha256,f.size);
db.insertParts(outId,0,content,B.chunk);
bound=true;
const saved=path.join(dir,f.path),visible={...job,result,cleanupSucceeded:true};
fs.writeFileSync(saved,'not delivered');
await assert.rejects(deliveryAck(visible,dir));
fs.writeFileSync(saved,content);
const q=await deliveryAck(visible,dir);
assert.throws(()=>local({...q,delivered:[]}));
assert.throws(()=>local({...q,receiptDigest:'0'.repeat(64)}));
assert.throws(()=>db.local(q,false));
view.slot={jobId};assert.throws(()=>local(q));view.slot=null;
for(const [k,v] of Object.entries({cancel:'ACCEPTED',disputed:true,phase:'RECONCILING',cleanup:'PENDING',verdict:'INDETERMINATE'})){
  const was=job[k];job[k]=v;assert.throws(()=>local(q));job[k]=was;
}
db.run('UPDATE uploads SET meta=? WHERE id=?',canonical(begin),uploadId);
assert.throws(()=>local(q),/RETAIN/);
db.run('UPDATE uploads SET meta=? WHERE id=?',canonical({...begin,releaseVersion:1}),uploadId);
db.db.exec("CREATE TEMP TRIGGER fail_release BEFORE DELETE ON outputs BEGIN SELECT RAISE(ABORT,'interrupted'); END");
assert.throws(()=>local(q),/interrupted/);
db.db.exec("DROP TRIGGER fail_release");
assert.deepEqual(db.bytes(uploadId,0,data.length),data);
assert.deepEqual(db.bytes(outId,0,content.length,B.chunk),content);
db.run('UPDATE parts SET sum=? WHERE id=? AND pos=0','0'.repeat(64),outId);
assert.throws(()=>local(q),/SPOOL_DAMAGED/);
db.run('UPDATE parts SET sum=? WHERE id=? AND pos=0',f.sha256,outId);
assert.deepEqual(db.bytes(uploadId,0,data.length),data);
const random=id();
db.insertParts(random,0,content,B.local);
const pages=()=>db.one('PRAGMA page_count').page_count;
const free=()=>db.one('PRAGMA freelist_count').freelist_count;
const before=pages();
assert.equal(local({action:'stat',id:jobId,name:f.path}).sha256,f.sha256);
assert.equal(local(q).state,'RELEASED');
db.close();db=new ProjectStore(file,store,sid);
assert.equal(local(q).state,'RELEASED');
assert.equal(local(begin).jobId,jobId);
assert.throws(()=>local({action:'stat',id:jobId,name:f.path}));
assert.deepEqual(db.bytes(random,0,content.length),content);
assert.equal(db.one('SELECT count(*) n FROM parts WHERE id<>?',random).n,0);
assert.deepEqual(fs.readFileSync(saved),content);
const freed=free();assert.ok(freed>0);
db.insertParts(id(),0,content,B.local);
assert.ok(free()<freed && pages()<=before);
const report={summary,negative:bad.length,freed,before,after:pages(),reused:freed-free(),
  uid:process.getuid(),elapsedMs:Math.round(performance.now()-start)};
db.close();
fs.writeFileSync(path.join(process.env.VH_OUT,'summary.json'),JSON.stringify(report));
console.log(JSON.stringify(report));
