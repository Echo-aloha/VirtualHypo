import {test} from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {mkdtemp,realpath,rm,writeFile,rename,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';
import {saveResult,verifyOutput,uploadProject} from '../src/project-client.mjs';
import {requestFor} from '../src/project-model.mjs';
import {digest} from '../src/task-model.mjs';

async function fixture(t,alter=code=>code){
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'vh-check-')));
  const children=[],exec=childProcess.execFile;
  const mock=t.mock.method(childProcess,'execFile',(cmd,args,options,cb)=>{
    assert.ok(!Object.keys(options.env).some(n=>n.toUpperCase()==='VH3_WINDOWS_DOMAIN_TOKEN'));
    assert.ok(!args.join(' ').includes(root));
    const child=exec(cmd,[...args.slice(0,-1),alter(args.at(-1))],options,cb);
    children.push(child);
    return child;
  });
  syncBuiltinESMExports();
  t.after(async()=>{
    mock.mock.restore();syncBuiltinESMExports();
    await rm(root,{recursive:true,force:true,maxRetries:3});
    for(const p of children)assert.ok(p.exitCode!==null||p.signalCode!==null);
  });
  return {root,children};
}

const win={skip:process.platform!=='win32'};
test('two independent Windows uploads check all batches in two separate processes',win,async t=>{
  const {root,children}=await fixture(t);
  await writeFile(path.join(root,'main.cmd'),'@echo off\r\n');
  for(let i=0;i<2;i++){
    const task={platform:'windows',project:true,source:root,entrypoint:'main.cmd',language:'cmd',
      resourceProfile:'dev',idempotencyKey:'check-upload-'+i};
    let requestDigest;
    const id=randomUUID();
    await uploadProject(task,async q=>{
      if(q.action==='begin'){
        requestDigest=requestFor(q.task,q.project).requestDigest;
        return {requestDigest,uploadId:id,offset:0};
      }
      if(q.action==='put')return {offset:q.block.offset+q.block.length};
      assert.equal(q.action,'commit');return {requestDigest,jobId:id};
    });
    assert.equal(children.length,i+1);
    assert.equal(children[i].exitCode,0);
  }
});

for(const mode of ['clean','junction','wrong reply','unavailable']){
  test('Windows delivery checks every path before acknowledgement: '+mode,win,async t=>{
    const {root,children}=await fixture(t,code=>mode==='wrong reply'?code.replace("'OK '","'NO '"):mode==='unavailable'?'exit 2':code);
    const jobId=randomUUID(), targetBinding={jobId}, data=Buffer.from('proof');
    const result={targetBinding,files:[{path:'result.txt',external:true,size:data.length,
      sha256:createHash('sha256').update(data).digest('hex')}]};
    const resultDigest=digest(result),receipt={targetBinding,resultDigest,success:true};
    const job={jobId,platform:'windows',phase:'CLOSED',projectStream:1,temporaryProject:true,cleanupSucceeded:true,
      verdict:'PASSED',result,resultDigest,receipt,receiptDigest:digest(receipt)};
    let acks=0;
    const run=()=>saveResult(job,root,null,async q=>{assert.equal(q.action,'release');acks++;},async (_,targets)=>{
      const out=targets.get('result.txt');
      await verifyOutput(out);await writeFile(out,data);
      if(mode==='junction'){
        const parent=path.dirname(out),moved=parent+'-moved';
        await rename(parent,moved);await symlink(moved,parent,'junction');
      }
    });
    if(mode==='clean')await run();
    else await assert.rejects(run,/REPARSE_OR_UNAVAILABLE/);
    assert.equal(acks,mode==='clean'?1:0);
    assert.equal(children.length,1);
  });
}
