import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { call, nodes } from '../src/access.mjs';
import { roles, fixturePaths } from '../src/service-config.mjs';
import { endpoint, channel, authenticate, signedFrame, receive } from './fixture-pipe.mjs';

assert.equal(process.platform,'win32');
const scope=process.env.VH3_SCOPE=randomUUID();
process.env.VH3_TEST_TRANSPORT='fixture';
for (const role of roles) process.env['VH3_FIXTURE_'+role.toUpperCase()]=randomBytes(32).toString('hex');
const paths=Object.fromEntries(roles.map(role=>[role,fixturePaths(scope,role)]));
const root=path.dirname(paths.linux.root);
assert(!fs.existsSync(root));
const hosts=new Map();
const args=role=>['test/fixture-service.mjs',role];
function cli(...params) {
  const p=spawnSync(process.execPath,['cli.mjs',...params],{timeout:7500,encoding:'utf8',windowsHide:true});
  if (p.error) throw p.error;
  return {code:p.status,body:JSON.parse(p.status===0?p.stdout:p.stderr)};
}
async function start(role,mode='normal') {
  const child=spawn(process.execPath,[...args(role),mode],{windowsHide:true});
  hosts.set(role,child);
  let errors='';
  child.stderr.on('data',chunk=>{errors+=chunk;});
  const ready=await Promise.race([
    once(child.stdout,'data').then(([b])=>b.toString().trim()),
    once(child,'exit').then(()=>{throw Error('start failed '+errors);}),
    delay(4000,'timeout',{ref:false})
  ]);
  assert.equal(ready,'READY');
}
function mustRefuse(role) {
  const p=spawnSync(process.execPath,args(role),{encoding:'utf8',windowsHide:true,timeout:4000});
  assert.equal(p.status,1,p.stderr);
  assert.doesNotMatch(p.stdout,/READY/);
}
async function stop(role,crash=false) {
  const child=hosts.get(role);
  if (!child) return;
  if (child.exitCode===null && child.signalCode===null) {
    const closed=once(child,'close');
    if (crash) child.kill(); else child.stdin.end('stop\n');
    const result=await Promise.race([closed,delay(4000,null,{ref:false})]);
    if (!result) {child.kill(); await closed; throw Error('unresponsive stop');}
    if (!crash) assert.equal(result[0],0);
  }
  hosts.delete(role);
}
function envelope(fields={}) {
  return {version:'3.0',requestId:randomUUID(),platform:'linux',op:'nodeStatus',
    deadlineUtc:Date.now()+4500,payload:{},...fields};
}
const pipe=endpoint(scope,'linux');
async function raw(input,variant='normal') {
  const socket=net.connect(pipe);
  const io=channel(socket);
  try {
    await once(socket,'connect');
    const session=await authenticate(io,'linux');
    const frame=signedFrame('linux',session,Buffer.from(input));
    if (variant==='oversize') frame.writeUInt32BE(65537);
    if (variant==='invalid-proof') frame[4]^=1;
    if (variant==='split') {
      await io.write(frame.subarray(0,2)); await delay(25);
      await io.write(frame.subarray(2,40)); await delay(25);
      await io.write(frame.subarray(40));
    } else if (variant==='half') {
      await io.write(frame.subarray(0,39));
      return;
    } else await io.write(frame);
    return JSON.parse(await receive(io,'linux',session));
  } finally {socket.destroy();}
}

async function test(id,fn) {
  const start=Date.now();
  try {await fn(); console.log(id,'PASS',Date.now()-start,'ms');}
  catch (e) {console.error(id,'FAIL',e);throw e;}
}

try {
  for (const role of roles) {
    const p=spawnSync(process.execPath,['src/node-entry.mjs','init-test',scope,role],{windowsHide:true,encoding:'utf8'});
    assert.equal(p.status,0,p.stderr);
    await start(role);
  }
  await test('T01',async()=>{
    assert.notEqual(paths.linux.db,paths.windows.db);
    assert.notEqual(pipe,endpoint(scope,'windows'));
    assert.notEqual(hosts.get('linux').pid,hosts.get('windows').pid);
    const initial=cli('nodes');
    assert.equal(initial.code,0);
    const [linux,windows]=initial.body;
    for (const info of initial.body) {
      assert.equal(info.dispatchable,false);
      assert.equal(info.identity,'SYNTHETIC');
      assert.equal(info.state,'TEST_FIXTURE');
    }
    assert.notEqual(linux.instanceId,windows.instanceId);
    assert.deepEqual(cli('nodes'),initial);
    mustRefuse('linux');
    for (const role of roles) {
      const other=role==='linux'?'windows':'linux';
      const before=await call(other,'nodeStatus');
      await stop(role);
      assert.deepEqual(await call(other,'nodeStatus'),before);
      await start(role);
    }
  });
  await test('T02',async()=>{
    const requests=Array.from({length:8},()=>call('linux','nodeStatus'));
    assert.equal(new Set((await Promise.all(requests)).map(r=>r.instanceId)).size,1);
    const occupied=[];
    try {
      for (let i=0; i<8; i++) {
        const socket=net.connect(pipe);
        occupied.push(socket);
        const io=channel(socket);
        await once(socket,'connect');
        await authenticate(io,'linux');
      }
      await assert.rejects(call('linux','nodeStatus'));
      assert.equal((await call('windows','nodeStatus')).platform,'windows');
    } finally { for (const socket of occupied) socket.destroy(); }
    await delay(60);
    const req=envelope();
    assert.equal((await raw(JSON.stringify(req),'split')).requestId,req.requestId);
    for (const [fields,code] of [[{platform:'windows'},'WRONG_PLATFORM'],[{version:'4.0'},'PROTOCOL_MISMATCH'],
      [{deadlineUtc:1},'DEADLINE'],[{op:'maintenance'},'OP_NOT_ALLOWED']]) {
      assert.equal((await raw(JSON.stringify(envelope(fields)))).error.code,code);
    }
    for (const invalid of ['{',Buffer.from([255]),'{"op":"nodeStatus","op":"other"}','{"a":{"b":{}}}']) {
      assert.equal((await raw(invalid)).error.code,'INVALID_MESSAGE');
    }
    await assert.rejects(raw('{}','oversize'));
    const empty=net.connect(pipe);
    empty.on('error',()=>{});
    await once(empty,'connect');
    const idleStart=Date.now();
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{empty.destroy();reject(Error('unbounded idle read'));},3500);
      empty.once('close',()=>{clearTimeout(timer);resolve();});
    });
    assert(Date.now()-idleStart<3500);
    await raw(JSON.stringify(req),'half');
    const disconnected=net.connect(pipe);
    await once(disconnected,'connect');
    disconnected.destroy();
    const old=await call('linux','nodeStatus');
    await stop('linux');
    await assert.rejects(call('linux','nodeStatus'),{code:'SERVICE_UNAVAILABLE'});
    await start('linux');
    assert.notEqual((await call('linux','nodeStatus')).instanceId,old.instanceId);
  });
  await test('T03',async()=>{
    for (const role of roles) {
      const other=role==='linux'?'windows':'linux';
      const prior=await call(other,'nodeStatus');
      await stop(role,true);
      await assert.rejects(call(role,'nodeStatus'),{code:'SERVICE_UNAVAILABLE'});
      assert.deepEqual(await call(other,'nodeStatus'),prior);
      await start(role,'stall');
      const then=Date.now();
      const results=await nodes();
      const elapsed=Date.now()-then;
      assert.equal(results.find(x=>x.platform===role).error.code,'DEADLINE');
      assert.deepEqual(results.find(x=>x.platform===other),prior);
      assert(elapsed<5500);
      console.log(role,'fault isolated; aggregate ms',elapsed);
      await stop(role);
      await start(role);
    }
    await stop('linux');
    const dir=path.dirname(paths.linux.db);
    fs.renameSync(dir,dir+'.saved');
    mustRefuse('linux');
    assert(!fs.existsSync(dir));
    assert.equal((await call('windows','nodeStatus')).platform,'windows');
    fs.renameSync(dir+'.saved',dir);
    await start('linux');
  });
  await test('T04',async()=>{
    await stop('linux');
    const {code,body}=cli('nodes');
    assert.equal(code,0);
    assert.equal(body[0].error.code,'SERVICE_UNAVAILABLE');
    assert.equal(body[1].dispatchable,false);
    assert.equal(cli('node','linux').code,1);
    assert.equal(cli('result','windows',randomUUID()).body.code,'NOT_IMPLEMENTED');
    assert.equal(cli('cancel','windows',randomUUID()).body.code,'NOT_IMPLEMENTED');
    const job=path.join(root,'synthetic.json');
    fs.writeFileSync(job,JSON.stringify({platform:'windows',source:'absent-synthetic-input',entrypoint:'x.py'}));
    assert.equal(cli('submit',job).body.code,'NOT_IMPLEMENTED');
    assert(!fs.existsSync('.vh3-state'));
    for(const file of ['cli.mjs','mcp.mjs']) assert.match(fs.readFileSync(file,'utf8'),/from '.\/src\/access.mjs'/);
    assert.doesNotMatch(fs.readFileSync('src/access.mjs','utf8'),/fork\(|node-entry|node:sqlite|store\.mjs/);
    await start('linux');
  });
  await test('T05',async()=>{
    const id=randomUUID();
    const code="import {call} from './src/access.mjs'; console.log(JSON.stringify(await call('linux','testRecord',{id:'"+id+"'})))";
    const p=spawnSync(process.execPath,['--input-type=module','-e',code],{windowsHide:true,timeout:6000,encoding:'utf8'});
    assert.equal(p.status,0,p.stderr);
    assert.equal(JSON.parse(p.stdout).recorded,true);
    assert.equal((await call('linux','testRead',{id})).recorded,true);
    assert.equal((await call('windows','testRead',{id})).recorded,false);
    await stop('linux',true); await start('linux');
    assert.equal((await call('linux','testRead',{id})).recorded,true);
    assert.equal((await call('linux','testRead',{id:randomUUID()})).recorded,false);
    await stop('linux');
    const db=paths.linux.db;
    const read=new DatabaseSync(db,{readOnly:true});
    assert.equal(read.prepare('SELECT count(*) AS n FROM probes').get().n,1);
    read.close();
    fs.renameSync(db,db+'.saved');
    mustRefuse('linux');
    assert(!fs.existsSync(db));
    fs.writeFileSync(db,'known corrupt fixture');
    mustRefuse('linux');
    assert.equal(fs.readFileSync(db,'utf8'),'known corrupt fixture');
    fs.unlinkSync(db);
    fs.linkSync(paths.windows.db,db);
    mustRefuse('linux');
    fs.unlinkSync(db);
    fs.renameSync(db+'.saved',db);
    await start('linux');
  });
  await test('T06',async()=>{
    for (const extra of [{submitterSid:'S-1-0-0'},{command:'synthetic'},{vmId:randomUUID()},{executable:'unused'}]) {
      assert.equal((await raw(JSON.stringify(envelope(extra)))).error.code,'INVALID_FIELDS');
      await assert.rejects(call('linux','submit',extra),{code:'INVALID_FIELDS'});
    }
    await assert.rejects(raw(JSON.stringify(envelope()),'invalid-proof'));
    assert.throws(()=>fixturePaths('not-a-test-scope','linux'),/TEST_SCOPE_REQUIRED/);
    assert.throws(()=>fixturePaths(scope,'../other'),/INVALID_PLATFORM/);
    const blocked=spawnSync(process.execPath,['cli.mjs','node','linux'],{
      env:{...process.env,VH3_SCOPE:'production'},encoding:'utf8',timeout:5500,windowsHide:true
    });
    assert.equal(blocked.status,1);
    assert.equal(JSON.parse(blocked.stderr).code,'TEST_SCOPE_REQUIRED');
    await stop('linux');
    let count=0;
    const fake=net.createServer(socket=>{
      socket.on('error',()=>{});
      socket.on('data',data=>{count+=data.length; socket.write(Buffer.alloc(64));});
    });
    fake.listen(pipe); await once(fake,'listening');
    try {
      await assert.rejects(call('linux','testRecord',{id:randomUUID()}),{code:'SERVER_IDENTITY_MISMATCH'});
      assert.equal(count,32,'only challenge bytes may reach a wrong endpoint');
    } finally { await new Promise(resolve=>fake.close(resolve)); }
    console.log('synthetic proof rejected; transmitted challenge bytes',count);
  });
} finally {
  const stopped=await Promise.allSettled([...hosts.keys()].map(role=>stop(role)));
  for (const result of stopped) if (result.status==='rejected') throw result.reason;
  assert.equal(hosts.size,0);
  if (path.basename(root)===scope && path.basename(path.dirname(root))==='VirtualHypoV3-A1')
    fs.rmSync(root,{recursive:true,force:true});
  console.log('owned test hosts stopped; UUID fixture removed');
}
