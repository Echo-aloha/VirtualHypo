import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initialize } from '../deploy/initialize.mjs';
import { openService, files } from '../src/service-storage.mjs';
import { openController } from '../src/service-core.mjs';
import { randomUUID } from 'node:crypto';

const lab=fs.realpathSync(process.cwd());
assert.equal(path.basename(lab),'B1-verify');
assert.equal(path.basename(path.dirname(lab)),'test-output');
const root=fs.mkdtempSync(path.join(lab,'run-service-'));
const linux='linux', windows='windows';
const jobs=path.join(root,linux,'state','jobs.sqlite');
const {config,anchor}=files(root,linux);
const open=()=>openService(root,linux);
function change(file,sql) {
  const db=new DatabaseSync(file);
  try { db.exec(sql); } finally { db.close(); }
}
let a,b;
try {
  for (const role of [linux,windows]) {
    for (const dir of ['config','state']) fs.mkdirSync(path.join(root,role,dir),{recursive:true});
    assert.throws(()=>openService(root,role));
    assert.equal(fs.readdirSync(path.join(root,role,'state')).length,0);
    initialize(root,role);
    assert.throws(()=>initialize(root,role),/ALREADY_PROVISIONED/);
  }
  a=open();
  b=openService(root,windows);
  const first=a.status(), peer=b.status();
  assert.notEqual(first.dbId,peer.dbId);
  assert.throws(open,/DB_BUSY/);
  const core=openController('a2',linux,null,a);
  const call=op=>core.handle(Buffer.from(JSON.stringify({version:'3.0',op,platform:linux,requestId:randomUUID(),
    deadlineUtc:Date.now()+3000,payload:{}})),'S-1-5-21-1-2-3-1000');
  assert.equal(call('nodeStatus').data.state,'STORAGE_READY');
  for (const op of ['submit','getResult','cancel']) assert.equal(call(op).error.code,'NOT_IMPLEMENTED');
  const old=fs.readFileSync(jobs);
  core.close(); a=null;
  a=open();
  assert.equal(a.status().probeId,first.probeId);
  assert.equal(a.status().controllerEpoch,first.controllerEpoch+1);
  assert.equal(a.status().dispatchable,false);
  a.close(); a=null;
  const original=fs.readFileSync(jobs);
  for (const file of [jobs,anchor,config]) {
    const bytes=fs.readFileSync(file);
    fs.unlinkSync(file);
    assert.throws(open);
    assert(!fs.existsSync(file));
    fs.writeFileSync(file,'bad file');
    assert.throws(open);
    fs.writeFileSync(file,bytes);
  }
  fs.writeFileSync(jobs,old);
  assert.throws(open,/ROLLBACK_SUSPECTED/);
  fs.writeFileSync(jobs,original);
  for (const sql of ['PRAGMA user_version=88',"UPDATE node_state SET eligibility='READY'",
    'DROP TRIGGER freeze_schema_version_UPDATE']) {
    change(jobs,sql);
    assert.throws(open);
    fs.writeFileSync(jobs,original);
  }
  const cfg=fs.readFileSync(config);
  fs.copyFileSync(files(root,windows).config,config);
  assert.throws(open,/DB_IDENTITY/);
  fs.writeFileSync(config,cfg);
  a=open();
  assert.equal(a.status().probeId,first.probeId);
  assert.deepEqual(b.status(),peer);
  console.log('Service storage PASS: explicit init, exclusive lock, restart, rejection, rollback, peer independence');
} finally {
  a?.close(); b?.close();
  if (path.dirname(root)===lab && path.basename(root).startsWith('run-service-')) fs.rmSync(root,{recursive:true,force:true});
}
