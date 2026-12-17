// Private host-only regression. Never upload to a VH node. Supply the locked SDK ESM closure as libraries.json.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
// On Windows pass exactly one role per run to bound native checker startup cost.
delete process.env.VH3_TEST_TRANSPORT;
process.env.VH3_WINDOWS_DOMAIN_TOKEN='0'.repeat(64);
const images = {client:'client/image',linux:'linux/image/Controller',windows:'windows/image'};
const selected = process.platform === 'win32' && !process.argv.includes('--guidance-only') ? [images[process.argv[2]]] : Object.values(images);
if (!selected.every(image => Object.values(images).includes(image))) throw Error('Expected client, linux or windows');
const base = fs.mkdtempSync(path.join(process.cwd(),'test-'));
function write(name,data){
  const file=path.join(base,name);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,data);
}
const read=name=>fs.readFileSync(new URL('../../'+name,import.meta.url),'utf8');
const lib=JSON.parse(read('libraries.json'));
for(const [name,source] of Object.entries(lib)){
  if(!/^[a-zA-Z0-9@_./-]+$/.test(name)||name.startsWith('/')||name.includes('..'))throw Error('library path');
  write('node_modules/'+name,source);
}
console.log(process.version,process.platform,JSON.parse(lib['@modelcontextprotocol/sdk/package.json']).version);
for(const image of selected){
  const win=image.startsWith('windows'), src=image+'/src/';
  write(image+'/mcp.mjs',read(image+'/mcp.mjs'));
  write(src+'handoff.mjs',read(src+'handoff.mjs.in').replace('io.test??handoff',"io.test??(()=> 'OK')"));
  for(const file of ['project-model','task-model','request','harness-gate','local-protocol'])
    write(src+file+'.mjs',read(src+file+'.mjs'));
  write(src+'e-profile.mjs',read(src+'e-profile.mjs.in').replace(/@@VH_GUID_(\d+)@@/g,'00000000-0000-4000-8000-00000000000$1'));
  let shell='pwsh.exe';
  if(process.platform==='win32'){
    const {ProgramFiles,SystemRoot}=process.env;
    if(!ProgramFiles || !SystemRoot || !path.isAbsolute(ProgramFiles) || !path.isAbsolute(SystemRoot)) throw Error('Expected absolute Windows system roots');
    const pwsh=path.join(ProgramFiles,'PowerShell','7','pwsh.exe');
    shell=fs.existsSync(pwsh)?pwsh:path.join(SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  }
  if(process.platform==='win32')console.log('Host checker shell',shell);
  // Record native checker failures in the disposable Linux image only.
  const checker=!image.startsWith('linux')?read(src+'project-client.mjs.in'):read(src+'project-client.mjs.in').replace(
    "import {execFile} from 'node:child_process';",
    "import {execFile as nativeExec} from 'node:child_process';\n"+
    "function execFile(file,args,options,cb){const start=performance.now();return nativeExec(file,args,options,(e,...out)=>{"+
    "if(e)console.error('native checker',Math.round(performance.now()-start),e.code,e.signal,e.killed);cb(e,...out)})}");
  write(src+'project-client.mjs',checker.replace(/'@@VH_HOST_ROOT_\d+@@[^']*pwsh.exe'/g,JSON.stringify(shell)));
  write(src+'service-config.mjs',`
    export const policy={enabled:true,exclude:['Blocked'],revision:'a'.repeat(32)},state={starts:0,begins:0,commits:0,queries:0,cancels:0};
    export const roles=['${win?'windows':'linux'}'],scopeFromEnv=()=>roles[0]+'-dev',checkRole=()=>{},uuid=/^[a-f0-9-]{36}$/;
    export const ownerPolicy=()=>state.unavailable?null:policy,ownerEnabled=()=>!!ownerPolicy()?.enabled;
    export function requireOwnerEnabled(revision){
      if(!ownerEnabled()||revision && policy.revision!==revision)
        throw Object.assign(Error(),{code:!ownerEnabled()?'OWNER_DISABLED':'OWNER_POLICY_CHANGED'});
      return policy;
    }`);
  const demand=win?'windows-demand':'dev-demand';
  write(src+'actual.mjs',read(src+demand+'.mjs.in'));
  write(src+'er-lifecycle.mjs','export const requireRunning=()=>{throw Error("unexpected SCM")};');
  write(src+demand+'.mjs',`
    import {state} from './service-config.mjs';
    import * as real from './actual.mjs';
    const start=async()=>{state.starts++;state.onStart?.()}, pause=async()=>{};
    export const readWindowsLifecycle=async()=>state.retired??({Phase:state.starts?'READY':'RECOVERED',
      Invocation:(state.starts?'1':'0').repeat(32),PersistentRuntime:true,ObservedAt:new Date().toISOString(),
      SessionId:'c'.repeat(32),Generation:1,G1:'PASS',G3:'PASS',Power:'Off',Controller:'Stopped',Adapter:'Stopped'});
    export const retirementSnapshot=(last,expected)=>real.retirementSnapshot(last,expected,{
      lifecycle:readWindowsLifecycle,facts:async()=>({ready:true,result:0,start:Date.parse(last.RequestedAt)-300})
    });
    export const requireWindowsControlRunning=async()=>{if(!state.starts)throw Error('not ready')};
    export const wakeWindows=(read,options)=>real.wakeWindows(read,{...options,lifecycle:readWindowsLifecycle,start,pause});
    export const wake=(r,op,read,options)=>real.wake(r,op,read,{...options,query:async()=>({state:state.starts?4:1,exit:0}),start,pause});`);
  const access=read(src+'access.mjs.in');
  const begin=access.indexOf('async function wire('),end=access.indexOf('export async function nodes(');
  if(begin<0||end<begin)throw Error('wire fixture');
  write(src+'access.mjs',access.slice(0,begin)+`
    import {state} from './service-config.mjs';
    import {requestFor} from './project-model.mjs';
    const jobId=randomUUID(),sessionId='c'.repeat(32);
    async function wire(platform,op,payload,scope,beforeSend){
      beforeSend?.();
      if(!state.starts||state.error)throw Object.assign(failure(state.error||'SCM_NOT_RUNNING'),{
        diagnostic:{platform,stage:'SCM_PREFLIGHT',delivery:'NONE'}});
      if(op==='nodeStatus')return {scope,platform,identity:'OS_PIPE',dispatchable:false,acceptsDevelopmentJobs:true,
        taskGrant:{sessionId,generation:1},project:{version:2}};
      if(op==='cancel'){state.cancels++;return {jobId,phase:'CLOSED',verdict:'CANCELLED'}}
      if(op==='getResult'){
        state.queries++;
        return state.responses?.shift()??{jobId,phase:'QUEUED'};
      }
      const q=unpackLocal(payload.data);
      if(q.action==='status'){
        state.checks++;
        if(state.lost==='unknown')throw failure('NO_SERVER');
        return {uploadId:jobId,jobId,requestDigest:state.digest};
      }
      if(q.action==='release'){state.acks=(state.acks??0)+1;return {state:'RELEASED',reason:'DELIVERED'}}
      if(q.action==='harnessSession')return {sessionId,state:'OPEN'};
      if(q.action==='begin'){
        state.onBegin?.();state.begins++;state.count=q.project.count;
        const {requestDigest}=requestFor(q.task,q.project);
        if(state.digest===requestDigest)return {jobId,requestDigest};
        state.digest=requestDigest;
        return {uploadId:jobId,offset:0,requestDigest};
      }
      if(q.action==='put')return {offset:q.block.offset+q.block.length};
      if(q.action==='commit'){
        state.commits++;
        state.onCommit?.();
        if(state.lost)throw failure('LOST_RESPONSE');
        return {jobId,uploadId:q.uploadId,requestDigest:state.digest};
      }
      throw Error(q.action);
    }
  `+access.slice(end));
}
write('verification/v306/check.mjs',read('verification/v306/check.mjs'));
const {check}=await import(pathToFileURL(path.join(base,'verification/v306/check.mjs')));
await check(selected);
