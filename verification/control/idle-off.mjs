// Run only in a disposable offline project. Each case owns fresh SQLite files.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID as id} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {compileFunction} from 'node:vm';
import {setTimeout as wait} from 'node:timers/promises';
import {inspect} from './Status.mjs';

function db(file,sql) {
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const d=new DatabaseSync(file);
  try {d.exec(sql);} finally {d.close();}
}
const lab=fs.realpathSync(fs.mkdtempSync(path.resolve('idle-')));
const windowsData=path.join(lab,'windows'), windowsStatus=path.join(windowsData,'last.json');
db(path.join(windowsData,'state/jobs.sqlite'),"CREATE TABLE node_state(singleton,eligibility,power);INSERT INTO node_state VALUES(1,'CLOSED','OFF');CREATE TABLE jobs(phase);CREATE TABLE active_slot(k)");
db(path.join(windowsData,'state/project-v2.sqlite'),'CREATE TABLE uploads(phase,meta)');
db(path.join(windowsData,'security/ledger/authority.sqlite'),"CREATE TABLE host_state(generation,admission);INSERT INTO host_state VALUES(1,'CLOSED');CREATE TABLE session(generation,state);INSERT INTO session VALUES(1,'RETIRED')");
fs.mkdirSync(path.join(windowsData,'security/automatic'));
fs.writeFileSync(path.join(windowsData,'security/automatic/runtime.json'),'{"Phase":"REUSABLE"}');
fs.writeFileSync(windowsStatus,JSON.stringify({Generation:1,Phase:'RECOVERED',Power:'Off',G1:'PASS',G3:'PASS',Verdict:'PASSED',Dispatchable:false}));

const report=[];
for(const variant of ['image','base']){
  const dir='./'+variant+'/';
  const load=name=>import(dir+name+'.mjs');
  const {TaskStore}=await load('task-store'), {Authority,seal}=await load('service-storage');
  const {catalog,ddl,location,version}=await load('task-schema'), {digest,requireThat:need}=await load('task-model');
  const {provision,ProjectStore}=await load('project-store'), {openController}=await load('service-core');
  const {packLocal,unpackLocal}=await load('e-profile'), {Scheduler}=await load('scheduler');
  const {statusOf,grantView}=await load('dev-policy'), {lifecycle}=await load('er-lifecycle');
  const {prepareAdapter,idleCandidate}=await load('dev-demand');
  for(const mode of ['prior','empty','unknown','stopping','nonexclusive','busy','queued','active','recovery','pending','reserved']){
    const root=fs.mkdtempSync(path.join(lab,variant+'-')),linuxData=path.join(root,'linux');
    const deployment={nodeId:id(),vmId:id(),platform:'linux',configGeneration:2,resourcePolicyVersion:1};
    const file=location(root,deployment),spool=path.join(linuxData,'state/project-v2.sqlite');
    const anchor=path.join(linuxData,'state/authority.sqlite'),clientSid='S-1-5-21-100-200-300-1001';
    db(file,'PRAGMA user_version='+version+';'+ddl);
    const d=new DatabaseSync(file),cfg={deployment,purpose:'E1_LINUX',dbId:id(),probeId:id(),expectedCatalog:catalog(d)};
    d.prepare('INSERT INTO schema_version VALUES(1,?,?,?,?,?,?,?,?)').run(cfg.dbId,version,version,digest(ddl),Date.now(),cfg.purpose,JSON.stringify(deployment),cfg.expectedCatalog);
    d.prepare("INSERT INTO node_state VALUES(1,?,1,'OFF','UNKNOWN',NULL,'CLOSED','INIT',1)").run(id());
    d.prepare("INSERT INTO state_events(eventId,at,actor,code,beforeState,afterState) VALUES(?,1,'INSTALLER','SERVICE_INITIALIZED','{}','{}')").run(cfg.probeId);
    d.close();provision(spool);
    db(anchor,'CREATE TABLE authority(k INTEGER PRIMARY KEY,epoch INTEGER,stable TEXT,pending TEXT)');
    const a=new DatabaseSync(anchor);
    a.prepare('INSERT INTO authority VALUES(1,1,?,NULL)').run(seal(cfg,{dbId:cfg.dbId,controllerEpoch:1,seq:1,eventId:cfg.probeId}));
    a.close();
    const panel=()=>inspect({windowsData,windowsStatus,linuxData},true);
    if(mode==='reserved'){
      db(anchor,'CREATE TABLE linux_recovery_reservation(released INTEGER);INSERT INTO linux_recovery_reservation VALUES(0)');
      assert.throws(()=>new Authority(cfg,anchor),/RECOVERY_RESERVED/);
      assert.equal(panel(),'RECOVERY_REQUIRED');report.push({variant,mode,refused:true});continue;
    }
    const journal=new Authority(cfg,anchor),pin=journal.owner;
    const store=new TaskStore({...cfg,root,currentOnly:true,owner:pin,journal,checkpoint:journal.checkpoint},s=>s);
    const projects=new ProjectStore(spool,store,clientSid);
    if(mode==='pending')projects.run("INSERT INTO uploads VALUES(?,?,?,'',?,?,0,NULL,'OPEN')",id(),clientSid,id(),
      JSON.stringify({session:projects.session,boot:null,releaseVersion:2}),Date.now()+60000);
    const events=[],requests=[],errors=[];
    const transport={stage:'OFF',guestBoot:null,guestStorage:null,blocked:null,waiting:false};
    let stopped=false, checked=false, frame;
    const rpc={live:true,currentOnly:true,platform:'linux',status:()=>transport,
      resetPower:()=>{transport.stage='OFF';transport.guestBoot=null},block:code=>{transport.blocked=code}};
    const send=async q=>{try{
      requests.push(q.op);
      assert.equal(q.op,'inspect');
      const result={ok:true,requestId:q.requestId,exclusive:true,offline:true,power:'OFF'};
      if(requests.length===(mode==='pending'?3:2)){
        const status=frame('nodeStatus');
        assert.equal(status.acceptsDevelopmentJobs,false);assert.equal(status.currentBlock,'OWNER_DISABLED');
        assert.equal(frame('submit',{}),'OWNER_DISABLED');
        assert.equal(frame('project',{action:'begin'}),'OWNER_DISABLED');
        assert.equal(frame('project',{action:'storage',after:0}).rows.length,0);
        checked=true;
        if(mode==='unknown')result.power='UNKNOWN';
        if(mode==='stopping')result.power='STOPPING';
        if(mode==='nonexclusive')result.exclusive=false;
        if(mode==='busy')projects.busy=()=>true;
        if(mode==='queued'){const read=store.inspect.bind(store);store.inspect=()=>({...read(),queued:[id()]});}
        if(mode==='active'){const read=store.inspect.bind(store);store.inspect=()=>({...read(),slot:{jobId:id()}});}
        if(mode==='recovery')transport.blocked='RECOVERY_REQUIRED';
      }
      return result;
    }catch(e){errors.push(e);throw e;}};
    // Reuse the original controller closure, including start(), handle() and onIdle().
    // Only the isolated fixture supplies process boundaries and an in-memory Adapter.
    const source=fs.readFileSync(dir+(mode==='prior'?'prior':'dev-service')+'.mjs','utf8');
    const first=source.indexOf('  let lastAdapter='),bridge=source.indexOf('  const rpc=linuxTransport(',first);
    const power=source.indexOf('  async function power(op)',bridge),end=source.indexOf('\n}',power);
    assert(first>0&&bridge>first&&power>bridge&&end>power);
    const env={randomUUID:id,store,projects,journal,clientSid,pin,need,send,rpc,Scheduler,lifecycle,prepareAdapter,
      idleCandidate,statusOf,grantView,unpackLocal,installation:id(),instanceId:pin.controllerInstanceId,
      role:'linux',scope:'linux-dev',toolPolicy:{versions:{}},resources:{},languages:[],B:{},permit:{idleSeconds:90},
      ownerEnabled:()=>false,marker:()=>false,current:()=>true,admissionBlock:()=>null,domain:null,
      audit:x=>events.push(x.event),stopSelf:()=>{stopped=true},fatal:e=>errors.push(e),fd:null,closeSync:()=>{}};
    const body="let stopping=false,shutdown=false,idleExiting=false,connected=false,revoked=null,lastActivity=0,lastClient=-1e5;\n"+
      source.slice(first,bridge)+source.slice(power,end);
    const service=compileFunction(body,Object.keys(env))(...Object.values(env));
    const controller=openController('a2','linux',null,service);
    frame=(op,data)=>{
      const payload={scope:'linux-dev'};if(data)payload.data=packLocal(data);
      const request={version:'3.0',platform:'linux',op,payload,requestId:id(),deadlineUtc:Date.now()+4900};
      const r=controller.handle(Buffer.from(JSON.stringify(request)),clientSid);
      assert.equal(r.requestId,request.requestId);
      if(!r.ok)assert.equal(r.error.code,'OWNER_DISABLED',op+': '+r.error.code);
      return r.ok?unpackLocal(r.data.data):r.error.code;
    };
    await service.begin();
    for(let i=0;i<150&&!checked&&!errors.length;i++)await wait(10);
    await wait(10);
    if(errors.length)throw errors[0];
    assert(checked,JSON.stringify({mode,events,requests,transport}));
    const node=store.inspect().node;
    const retired=events.filter(e=>e==='SESSION_OFF').length;
    const complete=['empty','pending'].includes(mode);
    assert.equal(node.power,complete?'OFF':'UNKNOWN',mode);
    assert.equal(stopped,complete||mode==='prior',mode);
    assert.equal(retired,mode==='pending'?1:0,JSON.stringify({variant,mode,events,requests}));
    assert.equal(projects.pendingSession(),false);
    assert.equal(journal.row().pending,null);
    assert.equal(journal.row().stable,seal(cfg,store.inspect().checkpoint));
    await controller.close();
    const proof=panel();
    assert.equal(proof,complete?'STOPPED':'RECOVERY_REQUIRED',mode);
    const verify=new DatabaseSync(file,{readOnly:true});
    const observations=verify.prepare("SELECT count(*) n FROM state_events WHERE code='OBSERVED'").get().n;
    assert.equal(observations,complete?1:0,mode);
    assert.equal(verify.prepare('SELECT count(*) n FROM jobs').get().n,0);
    verify.close();
    report.push({variant,mode,proof,stopped,observations,retired,requests});
  }
}
fs.writeFileSync('proof.json',JSON.stringify({node:process.version,report},null,2));
console.log(report.length,'cases passed');
