// Explicit pre-SCM probe for a Windows lab that permits the reviewed binary.
// Never installs a service. Client and server run under the same test account.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { call, nodes } from '../src/access.mjs';
import { roles, fixturePaths } from '../src/service-config.mjs';

assert.equal(process.platform,'win32');
assert.equal(process.argv[2],'--native-test');
assert.equal(process.env.VH3_TEST_TRANSPORT,undefined);
const host=fileURLToPath(new URL('../build/VhController-R1.exe',import.meta.url));
const scope=process.env.VH3_SCOPE=randomUUID();
const root=path.dirname(fixturePaths(scope,'linux').root);
assert(!fs.existsSync(root));
const active=new Map();
async function launch(role) {
  const child=spawn(host,['listen',scope,role],{windowsHide:true});
  active.set(role,child);
  child.stderr.pipe(process.stderr);
  const ready=await Promise.race([
    once(child.stdout,'data').then(([line])=>line.toString()),
    once(child,'exit').then(([code])=>'EXIT '+code),
    delay(10000,'TIMEOUT',{ref:false})
  ]);
  assert.match(ready,/^READY VirtualHypoV3\.test\./);
}
async function stop(role) {
  const child=active.get(role);
  if (!child) return;
  active.delete(role);
  if (child.exitCode!==null || child.signalCode!==null || !child.pid) return;
  const closed=once(child,'close');
  child.stdin.end('stop\n');
  const result=await Promise.race([closed,delay(6000,null,{ref:false})]);
  if (!result) {child.kill(); await closed; throw Error('native stop timeout');}
  assert.equal(result[0],0);
}
try {
  for (const role of roles) {
    const p=spawnSync(process.execPath,['src/node-entry.mjs','init-test',scope,role],{windowsHide:true,timeout:5000});
    assert.equal(p.status,0);
    await launch(role);
  }
  const first=await nodes();
  console.log('native results',JSON.stringify(first));
  for (const r of first) {
    assert.equal(r.identity,'OS_PIPE');
    assert.equal(r.dispatchable,false);
  }
  assert.deepEqual(await nodes(),first);
  const id=randomUUID();
  assert.equal((await call('linux','testRecord',{id})).recorded,true);
  assert.equal((await call('windows','testRead',{id})).recorded,false);
  const invoke=input=>spawnSync(host,['client',scope,'linux'],{input,encoding:'utf8',windowsHide:true,timeout:6000});
  const oversize=invoke(Buffer.alloc(65537));
  assert.equal(oversize.status,1);
  assert.equal(oversize.stderr.trim(),'FRAME_LIMIT');
  const bad=invoke('{');
  assert.equal(JSON.parse(bad.stdout).error.code,'INVALID_MESSAGE');
  const denied=await call('linux','repair').catch(e=>e);
  assert.equal(denied.code,'OP_NOT_ALLOWED');
  const marker=path.join(fixturePaths(scope,'linux').root,'config','instance');
  const saved=fs.readFileSync(marker);
  try {
    fs.writeFileSync(marker,'wrong-test-instance');
    const err=await call('linux','nodeStatus').catch(e=>e);
    assert.equal(err.code,'SERVER_IDENTITY_MISMATCH');
    assert.equal(err.diagnostic.delivery,'NONE');
  } finally { fs.writeFileSync(marker,saved); }
  const disconnected=spawn(host,['client',scope,'linux'],{windowsHide:true});
  const gone=once(disconnected,'close');
  disconnected.stdin.end();
  assert.equal((await gone)[0],1);
  assert.equal((await call('linux','nodeStatus')).identity,'OS_PIPE');
  const mcp=spawn(process.execPath,['mcp.mjs'],{windowsHide:true});
  const closed=once(mcp,'close');
  const reader=(await import('node:readline')).createInterface({input:mcp.stdout})[Symbol.asyncIterator]();
  async function rpc(id,method,params){
    mcp.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    if (!id) return;
    const row=await Promise.race([reader.next(),delay(8000,null,{ref:false}).then(()=>{throw Error('MCP deadline');})]);
    const msg=JSON.parse(row.value);
    assert.equal(msg.id,id);
    return msg.result;
  }
  try {
    const init=await rpc(1,'initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'a2r',version:'1'}});
    assert.equal(init.protocolVersion,'2025-11-25');
    await rpc(undefined,'notifications/initialized',{});
    assert.equal((await rpc(2,'tools/list',{})).tools.length,4);
    const query=async id=>JSON.parse((await rpc(id,'tools/call',{name:'review_environment_status',arguments:{}})).content[0].text);
    assert.deepEqual(await query(3),first);
    await stop('linux');
    const [missing,available]=await query(4);
    assert.equal(missing.error.code,'SERVICE_UNAVAILABLE');
    assert.equal(missing.error.diagnostic.stage,'PIPE_CONNECT');
    assert.deepEqual(available,first[1]);
    console.log('Native MCP 2025-11-25, four tools, both and partial PASS',JSON.stringify(missing));
  } finally {
    mcp.stdin.end();
    const done=await Promise.race([closed,delay(3000,null,{ref:false})]);
    if (!done) mcp.kill();
    assert.equal(done?.[0],0);
  }
  const [down,up]=await nodes();
  assert.equal(down.error.code,'SERVICE_UNAVAILABLE');
  assert.deepEqual(up,first[1]);
  await launch('linux');
  assert.equal((await call('linux','testRead',{id})).recorded,true);
  await assert.rejects(call('linux','submit',{submitterSid:'S-1-0-0'}),{code:'INVALID_FIELDS'});
  await assert.rejects(call('linux','submit'),{code:'NOT_IMPLEMENTED'});
  console.log('Native same-account control-plane checks passed');
} finally {
  const stopped=await Promise.allSettled([...active.keys()].map(stop));
  for (const result of stopped) if (result.status==='rejected') throw result.reason;
  if (path.basename(root)===scope && path.basename(path.dirname(root))==='VirtualHypoV3-A1')
    fs.rmSync(root,{recursive:true,force:true});
}
