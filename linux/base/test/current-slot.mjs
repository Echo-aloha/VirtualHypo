// A disposable pair of databases in the unprivileged Guest scratch volume.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {initialize} from '../deploy/initialize.mjs';
import {Authority,files} from '../src/service-storage.mjs';
import {TaskStore} from '../src/task-store.mjs';
import {target} from '../src/e-profile.mjs';
import {file,observation,peer,request} from './b1-fixture.mjs';
import {RecoveryManager} from '../src/recovery-manager.mjs';

assert.equal(process.getuid(),38102);
const root=fs.mkdtempSync(path.join(fs.realpathSync(process.env.VH_BUILD),'slot-'));
for(const n of ['state','config'])fs.mkdirSync(path.join(root,'linux',n),{recursive:true});
initialize(root,'linux',{controllerEpoch:7,deployment:target,storeId:randomUUID(),highWater:1});
const {config,anchor}=files(root,'linux'),cfg=JSON.parse(fs.readFileSync(config));
const sid='S-1-5-21-11-22-33-1001';
let journal,store;
function open(){
  journal=new Authority(cfg,anchor);
  store=new TaskStore({...cfg,root,journal,currentOnly:true,owner:journal.owner,checkpoint:journal.checkpoint},()=>sid);
}
function close(){store.close();journal.close();}
open();
assert.equal(store.takeover(true),'RECHECK');
const enqueue=()=>store.submit(sid,request('linux',randomUUID()),[file()]);
const old=enqueue();store.cancel(sid,old);
const held=enqueue();store.observeLinux(observation);
const slot=store.claim();store.prepare(slot);store.intent(slot,peer());close();
open();
const reads=[];
const rpc=Object.assign(async op=>{reads.push(op);return {status:'UNKNOWN'};},{currentOnly:true});
await new RecoveryManager(store,rpc).startup();
assert.deepEqual(reads,['queryExecution']);
assert.equal(store.get(sid,held).job.verdict,'INDETERMINATE');
close();
open();
assert.equal(store.takeover(true),'MAINTENANCE_REQUIRED');
assert.equal(store.inspect().slot.jobId,held);
assert.equal(store.inspect().node.eligibility,'QUARANTINED');
assert.equal(store.get(sid,old).job.verdict,'CANCELLED');
assert.equal(store.claim(),null);
close();
const report={currentReads:reads.length,restarted:true,held:true,historyRPC:0};
fs.writeFileSync(path.join(process.env.VH_OUT,'summary.json'),JSON.stringify(report));
console.log(JSON.stringify(report));
