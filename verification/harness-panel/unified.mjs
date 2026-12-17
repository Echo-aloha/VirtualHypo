// Disposable, synthetic host only. No installed client, real policy file, WPF or network.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {createPanel} from '../../client/image/src/panel-control.mjs';
import {gatePaths} from '../../client/image/src/harness-gate.mjs';

const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'vh305-unified-')));
const area=path.join(dir,'workspace');
fs.mkdirSync(path.join(area,'project'),{recursive:true});
const policy={root:area,version:1,exclude:['private'],enabled:true,revision:'3'.repeat(32)};
fs.mkdirSync(path.join(area,'other'));
let current=policy, launches=0;
const baseDir=path.join(dir,'gate');
for(const harnessId of ['agy','codex','deepseek','opencode']){
  const options={baseDir,harnessId,readOwnerPolicy:()=>current,launch:async()=>{launches++;return 'CANCELLED'}};
  const {invoke,snapshot}=createPanel(options);
  for(const role of ['linux','windows']){
    const read=()=>snapshot().roles[role];
    const bytes=()=>fs.readFileSync(gatePaths(harnessId,role,baseDir).file);
    const revision=()=>read().revision;
    const change=(subroots,extra={})=>invoke('subroots',{role,revision:revision(),subroots,...extra});
    assert.equal(read().status,'UNINITIALIZED_PAUSED');
    assert(!('instance' in read()));
    await assert.rejects(invoke('toggle',{role,enabled:false,cancelRunning:true}),{code:'INVALID_FIELDS'});
    await assert.rejects(invoke('toggle',{role,enabled:true,harnessId}),{code:'INVALID_FIELDS'});
    await assert.rejects(invoke('open_owner',{path:'ignored'}),{code:'INVALID_FIELDS'});
    await assert.rejects(change(['private']),{code:'OWNER_EXCLUDED'});
    await invoke('toggle',{role,enabled:true,revision:null});
    assert(read().effective);
    assert(!snapshot().roles[role==='linux'?'windows':'linux'].enabled);
    await change(['project','other']);
    await change(['project']);
    const before=bytes(),seen=revision();
    await assert.rejects(change([]),{code:'CONFIRM_INHERIT_REQUIRED'});
    assert.deepEqual(bytes(),before);
    const second=createPanel(options);
    assert.deepEqual(second.snapshot().roles[role].subroots,[{path:'project',valid:true}]);
    await second.invoke('subroots',{role,revision:seen,subroots:['other']});
    const newer=bytes();
    await assert.rejects(change([],{revision:seen,confirmInherit:true}),{code:'HARNESS_REVISION_CONFLICT'});
    assert.deepEqual(bytes(),newer);
    assert.equal(read().subroots[0].path,'other');
    await change([],{confirmInherit:true});
    assert.deepEqual(read().subroots,[]);
    await change(['project','other']);
    await assert.rejects(change([]),{code:'CONFIRM_INHERIT_REQUIRED'});
    await change([],{confirmInherit:true});
    for(const p of [null,{...policy,enabled:false}]){
      current=p;
      assert(!read().effective);
      await assert.rejects(invoke('toggle',{role,enabled:true,revision:revision()}),{code:p?'OWNER_DISABLED':'OWNER_CONTROL_UNAVAILABLE'});
      assert.equal((await invoke('open_owner')).ownerWindow,'CANCELLED');
    }
    current=policy;
    await invoke('toggle',{role,revision:revision(),enabled:false});
    assert.equal(createPanel(options).snapshot().roles[role].status,'PAUSED');
    console.log('PASS',harnessId,role,'confirm, stale revision rejected, bytes preserved, persistence, global precedence');
  }
}
assert.equal(launches,16);

const require=createRequire(import.meta.url);
const build=path.resolve(import.meta.dirname,'../../tools/build-panel/dist');
const {transformSync}=require('../../tools/build-panel/node_modules/esbuild');
const nativeBase=path.join(dir,'native');
const synthetic=path.join(dir,'policy.json');
fs.writeFileSync(synthetic,JSON.stringify(policy));
const io={...fs};
for(const key of ['lstatSync','readFileSync']){
  io[key]=(file,...rest)=>fs[key](file==='C:\\Program Files\\VirtualHypoV3-Owner\\control.json'?synthetic:file,...rest);
}
let remote, oc,opened=0;
class TypertRemoteService {
  constructor(ctx,service){this.ctx=ctx;assert.equal(service,'virtualHypoPanel');remote=this;}
}
const mocks={
  '@deepseek-ai/dsh-typert-protocol':{TypertRemoteService,Remote(fn,ctx){
    assert.equal(ctx.name,'exchange');assert.equal(typeof fn,'function');
    ctx.addInitializer(function(){assert.equal(this,remote)});
  }},
  'node:fs':io,
  'node:child_process':{execFile(file,args,opts,finish){
    assert.equal(file,'C:\\Program Files\\PowerShell\\7\\pwsh.exe');
    assert.deepEqual([...args],['-NoLogo','-NoProfile','-NonInteractive','-STA','-File','C:\\Program Files\\VirtualHypoV3-Dev\\A1\\Controller\\deploy\\open-owner.ps1']);
    assert(!('VH3_WINDOWS_DOMAIN_TOKEN' in opts.env));opened++;setImmediate(()=>finish(null,'CANCELLED\n'));
  }},
  'effect':{Schema:{String:'string'}},'solid-js':{},
  '@opencode/plugin/gui':{Ipc:{define:x=>x},Plugin:{define:x=>x}}
};
function evaluate(file,esm=false){
  let code=fs.readFileSync(path.join(build,file),'utf8');
  if(esm)code=transformSync(code,{format:'cjs',target:'es2022'}).code;
  const module={exports:{}};
  vm.runInNewContext(code,{module,exports:module.exports,Buffer,console,
    process:{env:{LOCALAPPDATA:nativeBase,VH3_WINDOWS_DOMAIN_TOKEN:'fixture'},pid:process.pid,platform:'win32'},
    require:id=>{if(id in mocks)return mocks[id];assert(['node:crypto','node:os','node:path','node:timers/promises'].includes(id),id);return require(id)}
  });
  return module.exports;
}
const dsh=evaluate('deepseek/index.js',true);
const ctx={invocation:{peer:{principal:{kind:'visitor'}}}};
dsh.apply(ctx);
const call=(api,action,args={})=>api.exchange(JSON.stringify({action,args})).then(JSON.parse);
await assert.rejects(call(remote,'open_owner'),/OWNER_ONLY/);
ctx.invocation.peer.principal.kind='owner';
evaluate('opencode/gui-experimental.cjs').default.main({provide(token,api){assert.equal(token.id,'virtualhypo.panel');oc=api}});
for(const [api,id] of [[remote,'deepseek'],[oc,'opencode']]){
  const reply=await call(api,'state');assert.equal(reply.data.harness,id);assert.equal(reply.data.global.status,'ENABLED');
  assert(!('instance' in reply.data.roles.windows));
  assert.equal((await call(api,'open_owner',{script:'no'})).error,'INVALID_FIELDS');
  assert.equal((await call(api,'toggle',{role:'windows',enabled:true,revision:null})).data.roles.windows.enabled,true);
  assert.equal((await call(api,'state')).data.roles.linux.enabled,false);
  assert.equal((await call(api,'open_owner')).data.ownerWindow,'CANCELLED');
}
assert.equal(opened,2);
console.log('PASS two packaged native host adapters with mock IPC, fixed identity, owner-only remote and fixed launch arguments');
