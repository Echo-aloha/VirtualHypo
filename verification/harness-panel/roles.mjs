// Node 24, offline disposable project only. No SDK, installed bridge or live service required.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';

const root=path.resolve(import.meta.dirname,'../..');
const lab=fs.mkdtempSync(path.join(tmpdir(),'vh305-roles-'));
const sid='a'.repeat(32), a=randomUUID(), b=randomUUID();
delete process.env.VH3_TEST_TRANSPORT;
delete process.env.VH3_WINDOWS_DOMAIN_TOKEN;
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const load=file=>import(pathToFileURL(file).href);

async function verifyRole(role,folder) {
  const platform=role==='windows'?'windows':'linux';
  const dir=path.join(lab,role,'src');
  fs.mkdirSync(dir,{recursive:true});
  const write=(name,body)=>fs.writeFileSync(path.join(dir,name),body);
  const src=name=>read(folder+'/src/'+name);
  for(const name of ['local-protocol.mjs','request.mjs','task-model.mjs','e-profile.mjs.in','access.mjs.in']){
    let text=src(name).replace(/@@VH_GUID_\d+@@/g,randomUUID())
      .replace(/@@VH_HOST_ROOT_\d+@@/g,'MockRoot').replace(/@@VH_NAMESPACE_\d+@@/g,'LinuxSite');
    assert(!text.includes('@@VH_'));
    if(name==='access.mjs.in'){
      assert(text.includes("import { spawn } from 'node:child_process';"));
      text=text.replace("import { spawn } from 'node:child_process';","import { spawn } from './pipe.mjs';");
    }
    write(name.replace(/\.in$/,''),text);
  }
  write('handoff.mjs','export async function waitTurn(){}');
  write('service-config.mjs',[
    'export const roles=["linux","windows"], uuid=/^[a-f0-9-]{36}$/;',
    'export const checkRole=()=>{},ownerEnabled=()=>true,requireOwnerEnabled=()=>{};',
    'export const scopeFromEnv=()=>'+JSON.stringify(platform+'-dev')+';'
  ].join('\n'));
  write('dev-demand.mjs','export function wake(){ throw Error("unexpected SCM wake"); }');
  write('er-lifecycle.mjs','export function requireRunning(){ if(!globalThis.online)throw Object.assign(Error(),{code:"SCM_NOT_RUNNING"}); }');
  write('windows-demand.mjs',[
    'export {requireRunning as requireWindowsControlRunning} from "./er-lifecycle.mjs";',
    'export const readWindowsLifecycle=()=>({Phase:"READY"});',
    'export async function wakeWindows(){globalThis.wakes++; return {taskGrant:globalThis.grant,project:{version:2}};}'
  ].join('\n'));
  write('project-client.mjs',[
    'export async function uploadProject(input,send,ready){await ready();',
    'await send({action:"begin",task:{platform:input.platform},project:{}});',
    'return send({action:"commit",uploadId:globalThis.job});}'
  ].join('\n'));
  write('pipe.mjs',[
    'import {EventEmitter} from "node:events";',
    'import {PassThrough} from "node:stream";',
    'import {packLocal,unpackLocal} from "./e-profile.mjs";',
    'import {validate} from "./local-protocol.mjs";',
    'export function spawn(file,args){',
    ' const c=new EventEmitter(); c.stdin=new PassThrough(); c.stdout=new PassThrough(); c.stderr=new PassThrough(); c.kill=()=>{};',
    ' c.stdin.on("data",raw=>{const req=JSON.parse(raw); const {platform,op,requestId,payload,version}=req;',
    ' const environment=platform+"-dev";validate(req,platform,false,environment);',
    ' const q=payload.data?unpackLocal(payload.data):payload;globalThis.calls.push({file,args,q,op});',
    ' const value=q.action==="harnessSession"?{sessionId:q.sessionId,state:"OPEN"}:{jobId:globalThis.job,phase:"CLOSED"};',
    ' c.stdout.write(JSON.stringify({version,requestId,op,ok:true,data:{environment,identity:"OS_PIPE",dispatchable:false,data:packLocal(value)}}));',
    ' c.emit("close",0);});return c;}'
  ].join('\n'));
  const api=await load(path.join(dir,'access.mjs'));
  globalThis.calls=[];globalThis.wakes=0;globalThis.job=randomUUID();globalThis.online=false;
  globalThis.grant={id:randomUUID(),sha256:'0'.repeat(64),generation:1,sessionId:sid,bootId:randomUUID()};
  await assert.rejects(api.lookupIfRunning(platform,globalThis.job),{code:'SCM_NOT_RUNNING'});
  if(platform==='linux'){
    await assert.rejects(api.runningLinuxStatus(),{code:'SCM_NOT_RUNNING'});
  }else{
    await assert.rejects(api.call('windows','nodeStatus'),{code:'SCM_NOT_RUNNING'});
  }
  assert.equal(globalThis.calls.length,0);
  globalThis.online=true;
  assert.equal((await api.lookupIfRunning(platform,globalThis.job)).jobId,globalThis.job);
  assert.equal(globalThis.calls.length,1);
  const [{file,args,op}]=globalThis.calls;
  assert.equal(op,'getResult');
  assert.deepEqual(args.slice(0,3),['client','a2',platform]);
  const bridge=role==='linux'?path.join(lab,role,'build','VhController-R1.exe'):
    'MockRoot\\'+(role==='client'?'LinuxSite':'VirtualHypoV3-Windows03')+'\\Controller\\build\\VhController-R1.exe';
  assert.equal(file,bridge);
  assert.equal(globalThis.wakes,0);
  if(platform==='windows'){
    await assert.rejects(api.windowsSessionControl('prepare',sid,a),{code:'WINDOWS_SESSION_STALE'});
    await api.windowsSessionControl('prepare',undefined,a);
    assert.deepEqual(globalThis.calls.at(-1).q,{action:'harnessSession',command:'prepare',sessionId:sid,instance:a});
    for(const command of ['keep','release','reset']){
      await api.windowsSessionControl(command,sid,a);
      assert.deepEqual(globalThis.calls.at(-1).q,{action:'harnessSession',command,sessionId:sid,instance:a});
    }
    assert.equal(globalThis.wakes,1);
    await assert.rejects(api.submit({platform,entrypoint:'example.js'},b),{code:'WINDOWS_DOMAIN_REQUIRED'});
    process.env.VH3_WINDOWS_DOMAIN_TOKEN='0'.repeat(64);
    await api.submit({platform,entrypoint:'example.js'},b);
    delete process.env.VH3_WINDOWS_DOMAIN_TOKEN;
    assert.deepEqual(globalThis.calls.slice(-2).map(x=>[x.q.action,x.q.instance]),[['begin',b],['commit',b]]);
    await api.windowsSessionControl('prepare');
    assert(!Object.hasOwn(globalThis.calls.at(-1).q,'instance'));
    // Load the real controller logic without importing any installed OS integrations.
    const business=src('windows-business.mjs');
    const first=business.indexOf('export function sessionControls()');
    const last=business.indexOf('// Only the existing Windows Controller',first);
    assert(first>=0 && last>first);
    write('controls.mjs',"import {requireThat as need,shape,uuid} from './task-model.mjs';\n"+business.slice(first,last));
    const {sessionControls}=await load(path.join(dir,'controls.mjs'));
    const effects=[];
    const command=(controls,instance,command,sessionId=sid)=>controls.command({
      action:'harnessSession',command,sessionId,...(instance===undefined?{}:{instance})
    },sid,value=>effects.push(value));
    const deny=(fn,code='HARNESS_SESSION_NOT_OWNED')=>{
      const count=effects.length;
      assert.throws(fn,{code});
      assert.equal(effects.length,count);
    };
    const c=sessionControls();
    for(const op of ['keep','release','reset'])deny(()=>command(c,b,op));
    deny(()=>command(c,b,'prepare','b'.repeat(32)),'WINDOWS_SESSION_STALE');
    assert.equal(command(c,a,'prepare'),'OPEN');
    assert.equal(command(c,a,'keep'),'OPEN');
    for(const other of [b,undefined,randomUUID()]){
      for(const op of ['prepare','keep','release','reset'])deny(()=>command(c,other,op));
    }
    c.submitted(a);
    c.submitted(b);
    for(const actor of [a,b,undefined]){
      for(const op of ['prepare','keep','release','reset'])deny(()=>command(c,actor,op));
    }
    for(const actor of [a,undefined]){
      for(const op of ['release','reset']){
        const next=sessionControls();
        next.submitted(actor);
        deny(()=>command(next,b,'prepare'));
        command(next,actor,'prepare');
        assert.equal(command(next,actor,op),op.toUpperCase());
      }
    }
  }
  console.log('PASS',role,'image routing, status and lookup',platform==='windows'?'and session ownership':'');
}

try {
  for(const [role,folder] of [['client','client/image'],['linux','linux/image/Controller'],['windows','windows/image']]){
    await verifyRole(role,folder);
  }
} finally {
  fs.rmSync(lab,{recursive:true,force:true});
}
