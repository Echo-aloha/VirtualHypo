import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { call, submit, lookup } from '../src/access.mjs';
import { openController } from '../src/service-core.mjs';
import { location } from '../src/task-schema.mjs';
import { existing, paths, FixtureAuthority, seal } from '../src/fixture-authority.mjs';
import { file, connect, alice } from './b1-fixture.mjs';
import { provision, transport } from './b2-fixture.mjs';

const lab = fs.realpathSync(process.cwd());
assert.equal(path.basename(lab),'B2-verify');
assert.equal(path.basename(path.dirname(lab)),'test-output');
const roots = [], children = new Set();
const linux='linux', windows='windows';
const peerKey = randomBytes(32).toString('hex');
Object.assign(process.env,{VH3_TEST_TRANSPORT:'b2',VH3_FIXTURE_LINUX:randomBytes(32).toString('hex'),
  VH3_FIXTURE_WINDOWS:randomBytes(32).toString('hex')});
function fresh() {
  const scope = process.env.VH3_SCOPE = randomUUID();
  const root = path.join(lab,'run-'+scope);
  fs.mkdirSync(root);
  roots.push(root);
  return root;
}
function bounded(p,what,ms=8000) {
  return Promise.race([p,wait(ms,null,{ref:false}).then(()=>{throw Error('deadline '+what);})]);
}
function launch(script,args=[],privateChannel=true) {
  const env = {...process.env};
  if (privateChannel) env.VH3_FIXTURE_PEER = peerKey;
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  const child=spawn(process.execPath,['--disable-warning=ExperimentalWarning',script,...args],
    {env,windowsHide:true});
  children.add(child);
  child.closed=once(child,'close');
  child.stdin.on('error',()=>{});
  child.errors='';
  child.stderr.on('data',chunk=>{child.errors=(child.errors+chunk).slice(-1024);});
  child.lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  return child;
}
async function line(child,expected) {
  const item=await bounded(child.lines.next(),expected);
  if (item.done) await child.closed;
  assert.equal(item.value,expected,child.errors||'unexpected '+item.value);
}
async function start(c,who,fault='',reject=false) {
  const child=launch('test/b2-'+who+'.mjs',[JSON.stringify(c),fault]);
  if (!reject) await line(child,'READY');
  else {
    const [code]=await bounded(child.closed,'denied start');
    children.delete(child);
    assert.equal(code,2,child.errors);
    return child.errors.trim();
  }
  return child;
}
async function stop(p,kill=false) {
  if (!p || !children.has(p)) return;
  if (kill) assert.ok(p.kill('SIGKILL'));
  else p.stdin.end();
  const [code,signal]=await bounded(p.closed,'stop');
  children.delete(p);
  if (kill) assert.ok(signal==='SIGKILL'||code!==0);
  else assert.equal(code,0,p.errors);
}
async function node(root,platform=linux,fault='',cut='') {
  const c=provision(root,platform);
  const peer=await start(c,'peer',fault);
  return {c,peer,service:await start(c,'service',cut)};
}
async function finish(...nodes) {
  for (const n of nodes) {await stop(n.service); await stop(n.peer);}
}
const input = (platform,key,timeoutSeconds=3) => ({platform,idempotencyKey:key,
  source:'b2:fixture',entrypoint:'main.py',timeoutSeconds});
const add = async (key,role=linux,t=3) => (await submit(input(role,key,t))).jobId;
const status = (role=linux) => call(role,'nodeStatus');
const cancel = (job,role=linux) => lookup(role,job,'cancel');
async function poll(fn,until,ms=8000) {
  const end=Date.now()+ms;
  let v;
  do {
    v=await fn();
    assert.equal(v.dispatchable,false);
    if (until(v)) return v;
    await wait(45);
  } while (Date.now()<end);
  assert.fail('poll '+JSON.stringify(v));
}
const done = (id,role=linux) => poll(()=>lookup(role,id),j=>j.phase==='CLOSED');
const running = id => poll(()=>lookup(linux,id),j=>j.phase==='AWAIT_RESULT');
function query(file,sql,...params) {
  const db=existing(file);
  try {return db.prepare(sql).all(...params).map(x=>({...x}));} finally {db.close();}
}
function counts(c) {
  const [r]=query(paths(c).peer,'SELECT total(runs) runs,total(starts) starts,total(cleans) cleans FROM attempts');
  const [ingress]=query(paths(c).peer,'SELECT runs FROM ingress');
  return [ingress.runs,r.starts,r.cleans];
}
function passed(j) {
  assert.equal(j.verdict,'PASSED');
  assert.equal(j.exitCode,0);
  assert.equal(j.cleanupSucceeded,true);
  assert.equal(j.artifactDigest,file('out.txt').sha256);
  assert.equal(j.artifacts,'VERIFIED');
  assert.equal(j.stdout,'OK');
  assert.ok(j.receiptId);
}
async function normal() {
  const root=fresh(), a=await node(root), b=await node(root,windows);
  const ids=await Promise.all(['one','two','three'].map(k=>add(k)));
  assert.equal(await add('one'),ids[0]);
  assert.equal(new Set(ids).size,3);
  const other=await add('one',windows);
  assert.notEqual(other,ids[0]);
  for (const id of ids) passed(await done(id));
  passed(await done(other,windows));
  assert.deepEqual(counts(a.c),[3,3,3]);
  assert.deepEqual(counts(b.c),[1,1,1]);
  const records=query(paths(a.c).peer,'SELECT binding FROM attempts ORDER BY rowid');
  const submitted=query(location(root,a.c.deployment),'SELECT jobId FROM jobs ORDER BY seq');
  assert.deepEqual(records.map(r=>JSON.parse(r.binding).jobId),submitted.map(r=>r.jobId));
  console.log('I01 PASS FIFO 3/3/3 results+artifact+receipt');
  await stop(a.service,true);
  assert.equal((await status(windows)).occupied,false);
  passed(await done(await add('two',windows),windows));
  assert.deepEqual(counts(b.c),[2,2,2]);
  console.log('I02 PASS distinct peers and DBs, Linux down, Windows 2/2/2');
  const spec=path.join(root,'job.json');
  fs.writeFileSync(spec,JSON.stringify(input(windows,'cli')),{flag:'wx'});
  const child=spawnSync(process.execPath,['cli.mjs','submit',spec],{encoding:'utf8',windowsHide:true,timeout:7000});
  assert.equal(child.status,0,child.stderr);
  const {jobId}=JSON.parse(child.stdout);
  passed(await done(jobId,windows));
  console.log('I03 PASS CLI exit=0, reconnected to original job');
  await finish(a,b);
}
async function crashes() {
  for (const [cut,expected,verdict] of [
    ['claim',[1,1,1],'PASSED'],['intent',[0,0,0],'INDETERMINATE'],
    ['sent',[1,1,1],'PASSED'],['result',[1,1,1],'PASSED'],
    ['cleanIntent',[1,1,0],'INDETERMINATE'],['lost',[1,1,1],'PASSED'],
    ['verdict',[1,1,1],'PASSED']
  ]) {
    const n=await node(fresh(),linux,cut==='lost'?'receiptLost':'',cut);
    const job=await add(cut);
    await line(n.service,'BREAK '+cut);
    const before=counts(n.c);
    await stop(n.service,true);
    const db=location(n.c.root,n.c.deployment);
    if (cut==='verdict') {
      const [v]=query(db,'SELECT count(*) n FROM verdicts');
      assert.equal(v.n,0);
    }
    if (cut==='sent') {
      await wait(350);
      const [row]=query(paths(n.c).peer,'SELECT result FROM attempts');
      assert.equal(JSON.parse(row.result).execution,'SUCCEEDED');
      console.log('I04 peer completed while controller offline');
    }
    if (cut==='sent' || cut==='lost') {
      await stop(n.peer,true);
      n.peer=await start(n.c,'peer');
    }
    n.service=await start(n.c,'service');
    const j=await done(job);
    assert.equal(j.verdict,verdict,cut);
    assert.equal(await add(cut),job);
    assert.deepEqual(counts(n.c),expected);
    const state=await status();
    assert.equal(state.occupied,verdict!=='PASSED');
    if (j.verdict==='PASSED') {
      passed(j);
      const [e]=query(paths(n.c).peer,'SELECT id,receipt FROM attempts');
      assert.equal(e.id,j.attemptId);
      assert.equal(JSON.parse(e.receipt).receiptId,j.receiptId);
    } else {
      assert.equal(state.testEligibility,'QUARANTINED');
      assert.equal(state.tries,3);
    }
    console.log('I04',cut,before.join('/'),'->',expected.join('/'),verdict,'slot='+state.occupied);
    await finish(n);
  }
}
async function ownership() {
  const n=await node(fresh());
  const refused=await start(n.c,'service','',true);
  assert.match(refused,/INSTANCE_BUSY/);
  passed(await done(await add('original')));
  const [old]=query(paths(n.c).peer,'SELECT binding FROM attempts');
  const binding=JSON.parse(old.binding);
  await stop(n.service,true);
  // Only the ownership negative tests use direct internal handles.
  const a=new FixtureAuthority(n.c);
  const s=connect({...n.c,owner:a.owner,checkpoint:a.checkpoint,journal:a});
  s.takeover();
  const previous={owner:a.owner,ticket:a.ticket};
  process.env.VH3_FIXTURE_PEER=peerKey;
  try {
    const oldRpc=transport(n.c,previous);
    await oldRpc('hello');
    await assert.rejects(transport(n.c,{...previous,owner:{...a.owner,controllerEpoch:1}})('hello'),
      {code:'STALE_GRANT'});
    await assert.rejects(transport(n.c,{...previous,ticket:randomUUID()})('hello'),{code:'STALE_GRANT'});
    a.close();
    const next=new FixtureAuthority(n.c);
    const current=connect({...n.c,owner:next.owner,checkpoint:next.checkpoint,journal:next});
    current.takeover();
    const rpc=transport(n.c,next);
    await rpc('hello');
    await assert.rejects(oldRpc('run',{binding}),{code:'STALE_GRANT'});
    await assert.rejects(rpc('run',{binding}),{code:'OLD_ATTEMPT'});
    await assert.rejects(rpc('queryResult',{binding:{...binding,bootId:randomUUID()}}),{code:'WRONG_BINDING'});
    assert.throws(()=>s.claim(),{code:'STALE_OWNER'});
    assert.throws(()=>current.prepare({workerClaimId:randomUUID()}),{code:'STALE_CLAIM'});
    assert.deepEqual(counts(n.c),[3,1,1]); // two deliberately rejected run frames
    assert.equal(query(paths(n.c).peer,'SELECT runs FROM attempts')[0].runs,1);
    current.close(); next.close(); s.close();
  } finally { delete process.env.VH3_FIXTURE_PEER; }
  await finish(n);
  console.log('I05 PASS duplicate denied, old writer/grant/worker/epoch/binding rejected');
}
async function checkpoints() {
  for (const cut of ['dbCommitted','checkpointWrite']) {
    const n=await node(fresh(),linux,'',cut);
    const ack=add(cut).then(()=>false,()=>true);
    await line(n.service,'BREAK '+cut);
    await stop(n.service,true);
    assert.ok(await ack);
    n.service=await start(n.c,'service');
    const job=await add(cut);
    passed(await done(job));
    assert.deepEqual(counts(n.c),[1,1,1]);
    console.log('I06',cut,'pending event recovered 1/1/1');
    await finish(n);
  }
  const root=fresh(), w=await node(root,windows);
  const scope=w.c.scope;
  const n=await node(root,linux);
  const c=n.c, db=location(root,c.deployment);
  await stop(n.service);
  const {checkpoint:cp,anchor}=paths(c);
  const oldDb=fs.readFileSync(db),oldCp=fs.readFileSync(cp);
  n.service=await start(c,'service');
  passed(await done(await add('advance')));
  await stop(n.service);
  const good=fs.readFileSync(db),copy=fs.readFileSync(cp),guard=fs.readFileSync(anchor);
  for (const name of ['noDB','badDB','identity','lowDB','noCP','badCP','lowCP','both','ahead','badSeal']) {
    const target=structuredClone(c);
    if (name==='noDB') fs.unlinkSync(db);
    if (name==='badDB') fs.writeFileSync(db,'broken');
    if (name==='identity') target.dbId=randomUUID();
    if (name==='lowDB' || name==='both') fs.writeFileSync(db,oldDb);
    if (name==='noCP') fs.unlinkSync(cp);
    if (name==='badCP') fs.writeFileSync(cp,'broken');
    if (name==='lowCP' || name==='both') fs.writeFileSync(cp,oldCp);
    if (['ahead','badSeal'].includes(name)) {
      const [row]=query(cp,'SELECT body FROM watermark');
      const head=JSON.parse(row.body);
      const text=name==='ahead'?seal(c,{...head,seq:head.seq+1,eventId:randomUUID()}):
        JSON.stringify({...head,checksum:'bad'});
      query(cp,'UPDATE watermark SET body=?',text);
      query(anchor,'UPDATE authority SET stable=?',text);
    }
    const denied=await start(target,'service','',true);
    if (name==='noDB') assert.equal(fs.existsSync(db),false);
    if (name==='noCP') assert.equal(fs.existsSync(cp),false);
    assert.deepEqual(counts(c),[1,1,1]);
    assert.equal(process.env.VH3_SCOPE,scope);
    assert.equal((await status(windows)).dispatchable,false);
    console.log('I06 denied',name,denied);
    fs.writeFileSync(db,good); fs.writeFileSync(cp,copy); fs.writeFileSync(anchor,guard);
  }
  passed(await done(await add('unaffected',windows),windows));
  await finish(n,w);
}
async function cancellations() {
  for (const fault of ['slow','cancelLost','natural','timeout']) {
    const n=await node(fresh(),linux,fault);
    const job=await add(fault,linux,fault==='timeout'?1:3);
    await running(job);
    if (fault==='slow') {
      const queued=await Promise.all(Array.from({length:8},(_,i)=>add('q'+i)));
      await assert.rejects(add('full'),{code:'QUEUE_FULL'});
      assert.equal(await add('q1'),queued[1]);
      for (const q of queued) {
        const j=await cancel(q);
        assert.equal(j.verdict,'CANCELLED');
        assert.equal(j.attemptId,null);
        assert.equal(j.cleanup,'NOT_REQUIRED');
      }
    }
    if (fault!=='timeout') {
      const requested=await cancel(job);
      assert.equal(requested.cancel,'REQUESTED');
      assert.equal(requested.verdict,'PENDING');
    }
    const j=await done(job);
    assert.equal(j.cleanupSucceeded,true);
    if (fault==='natural') { passed(j); assert.equal(j.cancel,'ALREADY_TERMINAL'); }
    else {
      assert.equal(j.exitCode,null);
      assert.equal(j.verdict,fault==='timeout'?'TIMED_OUT':'CANCELLED');
    }
    assert.deepEqual(counts(n.c),[1,1,1]);
    const [row]=query(paths(n.c).peer,'SELECT cancels FROM attempts');
    assert.equal(row.cancels,fault==='timeout'?0:1);
    if (fault==='cancelLost') assert.equal(query(location(n.c.root,n.c.deployment),
      "SELECT seq FROM state_events WHERE code='CANCEL_UNKNOWN'").length,1);
    console.log('I07',fault,j.verdict,j.cancel,'cleared');
    await finish(n);
  }
}
async function isolation() {
  for (const fault of ['runLost','resultLost','receiptLost','failed','cleanupFailed','wrongResult',
    'wrongReceipt','absent','silent']) {
    const root=fresh(), n=await node(root,linux,fault), w=await node(root,windows);
    const id=await add(fault), other=await add('healthy',windows);
    passed(await done(other,windows));
    const j=await done(id);
    const state=await status();
    const clear=['runLost','resultLost','receiptLost','failed'].includes(fault);
    if (clear && fault!=='failed') passed(j);
    else if (['failed','cleanupFailed'].includes(fault)) {
      assert.equal(j.verdict,'FAILED');
      assert.equal(j.exitCode,fault==='failed'?7:0);
    } else assert.equal(j.verdict,'INDETERMINATE');
    assert.equal(state.occupied,!clear);
    if (!clear) {
      assert.equal(state.testEligibility,'QUARANTINED');
      const pending=await add('held');
      await wait(150);
      assert.equal((await lookup(linux,pending)).phase,'QUEUED');
      passed(await done(await add('more',windows),windows));
    }
    if (['absent','silent'].includes(fault)) assert.equal(state.tries,3);
    const tally=counts(n.c);
    assert.deepEqual(tally,[1,1,['absent','silent','wrongResult'].includes(fault)?0:1]);
    console.log('I08',fault,j.verdict,tally.join('/'),'slot='+state.occupied,'queries='+state.tries);
    await finish(n,w);
  }
}
async function mcp() {
  const root=fresh(), n=await node(root), w=await node(root,windows,'slow');
  const client=launch('mcp.mjs',[],false);
  let serial=0;
  async function rpc(method,params) {
    const id=++serial;
    client.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    const frame=await bounded(client.lines.next(),method);
    assert.ok(!frame.done,client.errors);
    const response=JSON.parse(frame.value);
    assert.equal(response.id,id);
    assert.equal(response.jsonrpc,'2.0');
    assert.equal(response.error,undefined);
    return response.result;
  }
  const init=await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},
    clientInfo:{name:'b2-integration',version:'1'}});
  assert.equal(init.protocolVersion,'2025-11-25');
  client.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
  const tools=await rpc('tools/list',{});
  assert.equal(tools.tools.length,4);
  async function invoke(name,args,error=false) {
    const r=await rpc('tools/call',{name,arguments:args});
    assert.equal(r.isError??false,error,JSON.stringify(r));
    const data=JSON.parse(r.content[0].text);
    assert.equal(data.dispatchable,false);
    return data;
  }
  const invalid=await invoke('submit_review',{...input(linux,'bad'),source:'forbidden'},true);
  assert.equal(invalid.code,'INVALID_FIXTURE_TASK');
  const task=await invoke('submit_review',input(linux,'stdio'));
  const get=()=>invoke('get_review_result',{platform:linux,id:task.jobId});
  passed(await poll(get,j=>j.phase==='CLOSED'));
  const win=await invoke('submit_review',input(windows,'cancel'));
  const ref={platform:windows,id:win.jobId};
  await poll(()=>invoke('get_review_result',ref),j=>j.phase==='AWAIT_RESULT');
  assert.equal((await invoke('cancel_review',ref)).cancel,'REQUESTED');
  assert.equal((await poll(()=>invoke('get_review_result',ref),j=>j.phase==='CLOSED')).verdict,'CANCELLED');
  const last=await invoke('submit_review',input(windows,'survive'));
  await stop(client);
  assert.ok((await client.lines.next()).done);
  passed(await done(last.jobId,windows));
  const formal=openController('production',linux);
  for (const op of ['submit','getResult','cancel']) {
    const frame=Buffer.from(JSON.stringify({version:'3.0',platform:linux,requestId:randomUUID(),
      op,deadlineUtc:Date.now()+3000,payload:{}}));
    assert.equal(formal.handle(frame,'S-1-0-0').error.code,'ACCESS_DENIED');
    const denied=formal.handle(frame,'S-1-5-21-100-200-300-1001');
    assert.equal(denied.error.code,'NOT_IMPLEMENTED');
    assert.equal(denied.error.dispatchable,false);
  }
  formal.close();
  const scope=process.env.VH3_SCOPE;
  process.env.VH3_SCOPE='production';
  try { await assert.rejects(add('denied'),{code:'TEST_SCOPE_REQUIRED'}); }
  finally { process.env.VH3_SCOPE=scope; }
  delete process.env.VH3_TEST_TRANSPORT;
  try { await assert.rejects(add('wrongRoute'),{code:'TEST_SCOPE_REQUIRED'}); }
  finally { process.env.VH3_TEST_TRANSPORT='b2'; }
  console.log('I09 PASS MCP',init.protocolVersion,'tools=4 frames='+serial,'submit/result/cancel/exit; formal closed');
  await finish(n,w);
}

async function cleanup() {
  for (const child of children) if (child.exitCode===null && !child.signalCode) child.kill();
  await Promise.all([...children].map(p=>bounded(p.closed,'owned process exit')));
  for (const root of roots) {
    assert.equal(path.dirname(fs.realpathSync(root)),lab);
    assert.match(path.basename(root),/^run-[0-9a-f-]{36}$/);
    fs.rmSync(root,{recursive:true,maxRetries:4});
  }
}
try { await normal(); await crashes(); await ownership(); await checkpoints(); await cancellations(); await isolation(); await mcp(); } finally { await cleanup(); }
