// Offline image regression. Run in a disposable copy with synthetic policy and RPC peers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {PassThrough} from 'node:stream';
import {once} from 'node:events';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';

const guidanceOnly = process.argv.includes('--guidance-only');
const native = process.platform === 'win32';
const lower = p => p[0].toLowerCase() + p.slice(1);
const root = fs.realpathSync(path.resolve(import.meta.dirname,'../..'));
const src = path.join(root,'Allowed','CaseDir');
fs.mkdirSync(src,{recursive:true});
fs.writeFileSync(path.join(src,'main.py'),'print(1)');
fs.writeFileSync(path.join(src,'extra.py'),'print(2)');
process.env.XDG_STATE_HOME = process.env.LOCALAPPDATA = root;
process.argv = ['node','mcp.mjs','--harness','codex'];
export async function check(images) {
  const report = {};
  for (const image of images) report[image] = await checkRole(image);
  if(report['client/image'] && report['linux/image/Controller']){
    assert.deepEqual(report['client/image'],report['linux/image/Controller']);
  }
  assert.equal(new Set(Object.values(report).map(r=>r.instructions)).size,1);
  fs.writeFileSync(path.join(process.cwd(),'proof-'+(guidanceOnly?'all':images[0].split('/')[0])+'.json'),JSON.stringify({guidanceOnly,node:process.version,os:process.platform,report},null,2));
}

async function checkRole(image) {
  let common, guidance;
  const platform = image.startsWith('windows') ? 'windows' : 'linux';
  const win = platform === 'windows';
  const load = file => import(new URL('../../'+image+'/'+file,import.meta.url));
  const {policy,state} = await load('src/service-config.mjs');
  policy.root = root;
  const {gatePaths,checkSubroots} = await load('src/harness-gate.mjs');
  const gate = gatePaths('codex',platform);
  fs.mkdirSync(gate.harnessDir,{recursive:true});
  const setGate = enabled => fs.writeFileSync(gate.file,JSON.stringify({version:1,harness:'codex',role:platform,
    enabled,revision:'a'.repeat(32),updatedAt:'now',subroots:['Allowed']}));
  setGate(true);
  async function connect(n) {
    const input = new PassThrough(), output = new PassThrough();
    const start = StdioServerTransport.prototype.start;
    StdioServerTransport.prototype.start = function() {
      this._stdin=input; this._stdout=output; return start.call(this);
    };
    try { await load('mcp.mjs?instance='+n); } finally { StdioServerTransport.prototype.start=start; }
    let id = 0;
    async function rpc(method,params) {
      const response = once(output,'data');
      input.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n');
      const msg=JSON.parse((await response)[0]);
      assert.equal(msg.id,id); assert(!msg.error,JSON.stringify(msg.error));
      return msg.result;
    }
    const {instructions}=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}});
    assert.match(instructions,/离线.*串行.*总控.*白名单.*幂等/);
    assert.match(instructions,/VH 自身.*禁投.*直接离线替换/);
    assert.match(instructions,/常规调用无需 CLI.*内部源码.*部署/);
    if(n==='paused'){assert.match(instructions,/受限.*HARNESS_PAUSED/);return}
    assert.match(instructions,/本地接入已启用.*submit_review.*waitMs=30000/);
    common ??= instructions;
    assert.equal(instructions,common);
    input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const {tools}=await rpc('tools/list',{});
    const desc=Object.fromEntries(tools.map(t=>[t.name,t.description]));
    assert.equal(Object.keys(desc).length,tools.length);
    assert.match(desc.review_environment_status,/不唤醒.*SCM_NOT_RUNNING/);
    assert.match(desc.submit_review,/VH 自身.*禁投.*离线修复/);
    assert.match(desc.submit_review,/idempotencyKey.*Temp.*entrypoint.*include.*resourceProfile.*VH_OUT/);
    assert.match(desc.get_review_result,/QUEUED.*projectDirectory.*SHA-256.*RELEASED/);
    assert.match(desc.cancel_review,/jobId/);
    assert.match(desc.project_storage,/after/);
    const wait=tools.find(t=>t.name==='get_review_result').inputSchema.properties.waitMs;
    assert.equal(wait.minimum,0);assert.equal(wait.maximum,60000);
    assert.equal(!!desc.windows_harness_session,win);
    assert.match(desc.submit_review,win?/冷态直接提交.*python\/dev/:/冷态直接提交.*VH_OUT/);
    assert.match(desc.review_environment_status,/dispatchable:false.*acceptsDevelopmentJobs.*不能据此确认退役/);
    guidance={instructions,desc};
    return async (name,args,err) => {
      const reply=await rpc('tools/call',{name,arguments:args});
      const data=JSON.parse(reply.content[0].text);
      assert.equal(!!reply.isError,!!err,JSON.stringify(data));
      if(err)assert.equal(data.code,err,JSON.stringify(data));
      return data;
    };
  }
  const call=await connect(1);
  if(guidanceOnly)return guidance;
  const status='review_environment_status';
  const cold=await call(status,{platform},'SCM_NOT_RUNNING');
  assert.equal(cold.retirement,'UNKNOWN');
  for(const waitMs of [0,100]){
    await call('get_review_result',{platform,id:randomUUID(),waitMs},'SCM_NOT_RUNNING');
    assert.equal(state.starts,0);
  }
  assert.equal(cold.diagnostic.stage,'SCM_PREFLIGHT');
  assert.equal(cold.message,'SCM_NOT_RUNNING');
  assert.match(cold.hint,/submit_review/);
  assert.equal((await call(status,{}))[0].error.hint,cold.hint);
  for(const error of ['ACCESS_DENIED','SCM_STATUS_UNAVAILABLE','WINDOWS_LIFECYCLE_FENCED']){
    state.error=error;
    assert.equal((await call(status,{platform},error)).hint,undefined);
  }
  state.error=null;
  setGate(false);
  await connect('paused');
  assert.equal((await call(status,{platform})).state,'PAUSED');
  setGate(true);
  assert.equal(state.starts,0);
  const other=await connect(2);
  console.log(image,'SDK OK, no status wake');
  const source=native?lower(src):src;
  checkSubroots(source,policy,['Allowed']);
  assert.throws(()=>checkSubroots(path.join(root,'AllowedX'),policy,['Allowed']),{code:'HARNESS_OUTSIDE_SCOPE'});
  assert.throws(()=>checkSubroots(source,policy,['Blocked']),{code:'HARNESS_OUTSIDE_SCOPE'});
  assert.throws(()=>checkSubroots(root+'X',policy,['Allowed']),{code:'HARNESS_OUTSIDE_SCOPE'});
  const args={platform,source,entrypoint:'main.py',idempotencyKey:'single',...(win?{language:'python',resourceProfile:'dev'}:{})};
  if(native)console.log('native drive + gate OK',source.slice(0,2));
  const submit='submit_review';
  setGate(false);await call(submit,args,'HARNESS_PAUSED');setGate(true);
  policy.enabled=false;await call(submit,args,'OWNER_DISABLED');policy.enabled=true;
  state.unavailable=true;await call(submit,args,'OWNER_CONTROL_UNAVAILABLE');state.unavailable=false;
  await call(submit,{...args,source:root},'HARNESS_OUTSIDE_SCOPE');
  await call(submit,{...args,language:'python',resourceProfile:'build'},'TOOL_PROFILE');
  assert.equal(state.starts,0);
  for(const [change,code] of [
    [()=>setGate(false),'HARNESS_PAUSED'],
    [()=>{policy.revision='b'.repeat(32)},'OWNER_POLICY_CHANGED'],
    [()=>{policy.enabled=false},'OWNER_DISABLED'],
    [()=>{const doc=JSON.parse(fs.readFileSync(gate.file));doc.revision='c'.repeat(32);
          fs.writeFileSync(gate.file,JSON.stringify(doc))},'HARNESS_POLICY_CHANGED']
  ]){
    state.onStart=change;
    await call(submit,args,code);
    assert.equal(state.starts,1);assert.equal(state.begins,0);
    state.onStart=null;state.starts=0;policy.enabled=true;policy.revision='a'.repeat(32);setGate(true);
  }
  const api=await load('src/access.mjs');
  const submitWith=controller=>api.submit(args,undefined,undefined,controller.signal);
  const early=new AbortController();early.abort();
  await assert.rejects(submitWith(early),{code:'SUBMIT_INTERRUPTED'});
  assert.equal(state.starts,0);
  for(const point of ['onStart','onBegin','onCommit','unknown','found']){
    const cancel=new AbortController();
    state[point]=()=>cancel.abort();
    state.checks=0;
    if(['unknown','found'].includes(point)){
      state.lost=point;
      await assert.rejects(submitWith(cancel),e=>e.code==='LOST_RESPONSE' &&
        !!e.diagnostic?.uploadId && e.diagnostic.admission===(point==='found'?'JOB_FOUND':'UNKNOWN'));
      assert.equal(state.checks,1);assert.equal(state.commits,1);
    }else if(point==='onCommit'){
      const accepted=await submitWith(cancel);
      assert(accepted.jobId && accepted.uploadId && cancel.signal.aborted);
      assert.equal(state.commits,1);
    }else{
      await assert.rejects(submitWith(cancel),e=>point==='onStart'?
        ['AbortError','Error'].includes(e.name)&&cancel.signal.aborted:
        e.code==='SUBMIT_INTERRUPTED'&&!!e.diagnostic?.uploadId&&e.diagnostic.admission==='UPLOAD_ONLY');
      assert.equal(state.begins,point==='onStart'?0:1);
      assert.equal(state.commits,0);
    }
    assert.equal(state.cancels,0);assert.equal(state.starts,1);
    Object.assign(state,{[point]:null,lost:null,digest:null,starts:0,begins:0,commits:0});
  }
  console.log(image,'before wake, during wake, upload, accepted, lost reply (found/unknown) PASS');
  const first=await call('submit_review',args);
  assert(first.uploadId && first.jobId);
  if(win){
    const session='windows_harness_session';
    const {sessionId}=await call(session,{action:'prepare'});
    await other(session,{action:'release',sessionId},'HARNESS_SESSION_NOT_OWNED');
    await call(session,{action:'keep',sessionId});
  }

  assert(first.transfer); console.log('capture OK');
  assert.equal(state.count,1);
  assert.equal(state.commits,1);
  assert.equal(state.starts,1);
  if(win){
    const now=Date.now();
    state.retired={Phase:'RECOVERING',VmId:randomUUID(),Invocation:'1'.repeat(32),PersistentRuntime:true,Dispatchable:false,
      SessionId:'c'.repeat(32),Generation:1,JobId:first.jobId,Verdict:'PASSED',
      RequestedAt:new Date(now-15000).toISOString(),ObservedAt:new Date(now).toISOString()};
    const progress=await call(status,{platform});
    assert.equal(progress.retirement,'RETIRING');assert.equal(progress.state,'RECOVERING');
    assert.equal(progress.acceptsDevelopmentJobs,false);
    assert.equal((await other(status,{platform})).retirement,'UNKNOWN');
    state.retired.Reason='WINDOWS_RUNTIME_FAILURE';
    assert.equal((await call(status,{platform})).retirement,'UNKNOWN');
    console.log('PASS MCP normal G3 waits, foreign instance and recovery denied');
    state.retired={Phase:'RECOVERED',Invocation:'1'.repeat(32),PersistentRuntime:true,Dispatchable:false,
      SessionId:'c'.repeat(32),Generation:1,G1:'PASS',G3:'PASS',Power:'Off',Controller:'Stopped',Adapter:'Stopped',
      JobId:first.jobId,Verdict:'PASSED',RequestedAt:new Date(now-15000).toISOString(),ObservedAt:new Date(now).toISOString()};
    assert.equal((await call(status,{platform})).retirement,'RETIRED');
    assert.equal((await other(status,{platform})).retirement,'UNKNOWN');
    state.retired.Generation++;
    assert.equal((await call(status,{platform})).retirement,'UNKNOWN');
    state.retired=null;
    assert.equal(state.starts,1);
    console.log('PASS MCP anchored retirement, foreign instance and changed generation denied');
  }
  const replay=await other('submit_review',{...args,source:src});
  assert.equal(replay.jobId,first.jobId);
  assert(!replay.transfer);
  const ref={platform,id:first.jobId};
  if(win)await other('cancel_review',ref,'JOB_NOT_OWNED_BY_INSTANCE');
  assert.equal((await call('get_review_result',ref)).phase,'QUEUED');
  assert.equal(state.commits,1);
  const get='get_review_result';
  const before=state.queries;
  assert.equal((await call(get,{...ref,waitMs:0})).phase,'QUEUED');
  const pending=await call(get,{...ref,waitMs:40});
  assert(pending.waitExpired && pending.jobId===ref.id && pending.phase==='QUEUED');
  assert.equal(state.queries,before+2);
  state.responses=[{jobId:ref.id,phase:'RUNNING'},{jobId:ref.id,phase:'CLOSED',verdict:'PASSED'}];
  assert.equal((await call(get,{...ref,waitMs:30000})).phase,'CLOSED');
  assert.equal(state.queries,before+4);
  const abort=new AbortController();
  const observing=api.lookup(platform,ref.id,'result',undefined,{waitMs:60000,signal:abort.signal});
  setTimeout(()=>abort.abort(),20);
  await assert.rejects(observing,{name:'AbortError'});
  assert.equal(state.cancels,0);assert.equal(state.commits,1);
  assert.equal((await call('cancel_review',ref)).verdict,'CANCELLED');
  assert.equal(state.cancels,1);
  console.log(image,'direct, gate changes, replay, wait, abort PASS');
  await call(submit,{...args,idempotencyKey:'multi',include:['main.py','extra.py']});
  assert.equal(state.count,2);
  const {captureProject,saveResult,waitForWindowsImport}=await load('src/project-client.mjs');
  if(win){
    const prior={uploadId:first.uploadId,jobId:first.uploadId,requestDigest:'proof'};
    assert.equal(await waitForWindowsImport(async()=>prior,first.uploadId,'proof',Date.now()+3000),prior);
    await assert.rejects(waitForWindowsImport(async()=>({...prior,jobId:randomUUID()}),first.uploadId,'proof',
      Date.now()+3000),{code:'JOB_BINDING'});
  }
  const capture=(source,opts={})=>captureProject({...args,source,project:true,include:['main.py'],...opts});
  policy.root=native?lower(root):root;
  assert.equal((await capture(src,{include:['main.py','extra.py']})).descriptor.count,2);
  await assert.rejects(capture(root),{code:'OUTSIDE_WORKSPACE'});
  await assert.rejects(capture(root+'X'),{code:'OUTSIDE_WORKSPACE'});
  await assert.rejects(capture(path.join(root,'.hidden')),{code:'UNSAFE_SOURCE_ROOT'});
  await assert.rejects(capture(path.join(root,'Blocked')),{code:'OWNER_EXCLUDED'});
  await assert.rejects(capture(src+path.sep+'..'),{code:'SOURCE_REQUIRED'});
  await assert.rejects(capture(src.replace('CaseDir','casedir')),/UNSAFE_OBJECT|ENOENT|REPARSE/);
  await assert.rejects(capture(src,{include:['Main.py'],entrypoint:'Main.py'}),/UNSAFE_OBJECT|ENOENT|REPARSE/);
  await assert.rejects(capture(src,{language:'python',resourceProfile:'build'}),{code:'TOOL_PROFILE'});
  if(native){
    for(const p of ['\\\\host\\share','\\\\?\\C:\\tmp'])await assert.rejects(capture(p),{code:'SOURCE_REQUIRED'});
  }
  // Windows persistent volume cleanup refuses reparse points, even after a timeout.
  if(!native){
    const link=path.join(root,'Alias');
    fs.symlinkSync(src,link,'dir');
    try { await assert.rejects(capture(link),/UNSAFE_OBJECT/); }
    finally { fs.unlinkSync(link); }
  }
  const {digest}=await load('src/task-model.mjs');
  const jobId=randomUUID(),targetBinding={jobId};
  const file={path:'proof.txt',external:true,size:2,sha256:createHash('sha256').update('ok').digest('hex')};
  const result={targetBinding,files:[file]},resultDigest=digest(result);
  const receipt={targetBinding,success:true,resultDigest};
  const job={jobId,platform,phase:'CLOSED',verdict:'PASSED',temporaryProject:true,cleanupSucceeded:true,
    result,resultDigest,receipt,receiptDigest:digest(receipt)};
  await assert.rejects(saveResult({...job,receiptDigest:'0'.repeat(64)},src,assert.fail,assert.fail),/RECEIPT_DIGEST/);
  for(const p of [source,src]){
    const saved=await saveResult(job,p,(_,name,dest)=>fs.writeFileSync(dest,'ok'),ack=>{
      assert.equal(ack.delivered[0].sha256,file.sha256);return {state:'RELEASED'};
    });
    assert.equal(saved.delivery.state,'RELEASED');
    assert(saved.saved.receipt.startsWith(src+path.sep));
  }
  // Resolve a queued task through the MCP wait path and verify the existing
  // artifact on disk before the only release. A corrupt file must not be ACKed.
  state.responses=[{jobId,phase:'QUEUED'},job];
  const delivered=await call(get,{platform,id:jobId,projectDirectory:src,waitMs:30000});
  assert.equal(delivered.delivery.state,'RELEASED');assert.equal(state.acks,1);
  fs.writeFileSync(path.join(delivered.saved.artifacts,file.path),'no');
  await assert.rejects(saveResult(job,src,assert.fail,assert.fail),/DELIVERY_REQUIRED/);
  assert.equal(state.acks,1);
  await assert.rejects(saveResult(job,src.replace('CaseDir','casedir')),/UNSAFE_OBJECT|ENOENT|REPARSE/);
  console.log(image,'PASS',platform,process.platform);
  return guidance;
}
