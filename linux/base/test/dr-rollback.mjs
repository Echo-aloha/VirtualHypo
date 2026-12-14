// Called by dr-session.mjs --rollback only in the temporary SQLite fixture.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {Authority,seal} from '../src/service-storage.mjs';
import {TaskStore} from '../src/task-store.mjs';
import {catalog} from '../src/task-schema.mjs';

export function rollback({root,options,store,p,sid,jobs,file,spool,observation}){
  assert.equal(process.env.VH_ISOLATED,'temporary-sqlite');
  const {purpose,deployment,dbId,expectedCatalog,probeId}=options;
  const config={purpose,deployment,dbId,expectedCatalog,probeId};
  // First closed result models unmigrated evidence, plus an unrelated session.
  p.run("UPDATE uploads SET meta=json_remove(meta,'$.session','$.boot') WHERE job=?",jobs[0]);
  const other=randomUUID();
  p.run("INSERT INTO uploads VALUES(?,?,?,'',?,0,0,NULL,'RELEASED')",other,sid+'2',randomUUID(),
    JSON.stringify({session:randomUUID(),boot:randomUUID()}));
  const start=store.inspect().checkpoint,session=p.session,boot=p.boot;
  store.close();
  const anchor=path.join(root,'authority.sqlite'),init=new DatabaseSync(anchor);
  init.exec('CREATE TABLE authority(k INTEGER PRIMARY KEY,epoch INTEGER,stable TEXT,pending TEXT)');
  init.prepare('INSERT INTO authority VALUES(1,?,?,NULL)').run(start.controllerEpoch,seal(config,start));
  init.close();
  let journal;
  function open(){
    journal=new Authority(config,anchor);
    store=new TaskStore({...options,owner:journal.owner,checkpoint:journal.checkpoint,journal},x=>x===sid?sid:null);
    p.store=store;
    assert.equal(store.takeover(true),'RECHECK');
    store.observeLinux({...observation,power:'OFF',agentHealth:'UNKNOWN'});
  }
  const snapshot=()=>{
    const db=new DatabaseSync(file,{readOnly:true});
    try{
      assert.equal(catalog(db),expectedCatalog);
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
      const all=q=>db.prepare(q).all();
      const schema=all('SELECT * FROM sqlite_schema ORDER BY name');
      const guards=schema.filter(x=>x.type==='trigger'&&/^freeze_.*_DELETE$/.test(x.name));
      assert.ok(guards.length>=8);
      return {schema,tables:schema.filter(x=>x.type==='table').map(x=>all('SELECT * FROM "'+x.name+'"')),
        uploads:p.db.prepare('SELECT * FROM uploads ORDER BY id').all()};
    }finally{db.close();}
  };
  open();
  const before=snapshot(),stable=journal.row();
  const evidence=store.get(sid,jobs[0]),checkpoint=store.inspect().checkpoint;
  assert.equal(stable.pending,null);assert.equal(stable.stable,seal(config,checkpoint));
  const proto=Object.getPrototypeOf(p.db.prepare('SELECT 1')),run=proto.run;
  let injected=false;
  try{
    proto.run=function(...params){
      const result=run.apply(this,params);
      if(this.sourceSQL==='DELETE FROM jobs WHERE jobId=?'&&params[0]===jobs[1]&&result.changes===1){
        injected=true;throw Error('INJECT_AFTER_REAL_DELETE');
      }
      return result;
    };
    assert.throws(()=>p.endSession('OFF'));
  }finally{proto.run=run;}
  assert(injected);assert.deepEqual(snapshot(),before);assert.deepEqual(journal.row(),stable);
  assert.equal(p.session,session);assert.equal(p.boot,boot);
  store.close();journal.close();
  open();
  assert.deepEqual(journal.checkpoint,checkpoint);
  assert.deepEqual(p.endSession('OFF'),{jobs:1,uploads:1,expired:0});
  assert.deepEqual(store.get(sid,jobs[0]),evidence);
  assert.deepEqual(p.one('SELECT * FROM uploads WHERE id=?',other),before.uploads.find(r=>r.id===other));
  assert.throws(()=>store.get(sid,jobs[1]),/NOT_FOUND/);
  const end=store.inspect().checkpoint;
  assert.equal(journal.row().stable,seal(config,end));assert.equal(journal.row().pending,null);
  snapshot();store.close();journal.close();
  open();assert.deepEqual(journal.checkpoint,end);assert.deepEqual(store.get(sid,jobs[0]),evidence);
  p.close();store.close();journal.close();
  console.log(JSON.stringify({afterRealDelete:true,atomicRollback:true,schemaIntact:true,legacyPreserved:true,
    foreignSessionPreserved:true,authorityReopens:2,committedJobs:1}));
}
