import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {B} from '../src/project-model.mjs';
import {buildResultHeader,checkInputPackage,resultPackage,WindowsStreamHost} from '../src/windows-file-stream.mjs';
import {canonical} from '../src/task-model.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('only a result receiver can recover verified local bytes after a missing ACK', async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'vh3-route-terminal-'));
  t.after(async()=>{
    const {unlink,rmdir}=await import('node:fs/promises');
    await unlink(file);
    await rmdir(root);
  });
  const transferId=randomUUID();
  const host=Object.create(WindowsStreamHost.prototype);
  host.root=root;
  const file=host.file(transferId);
  await writeFile(file,Buffer.from('fixed test bytes'));
  const entry={state:'failed',ticket:{direction:'input'}};
  host.transfers=new Map([[transferId,entry]]);
  await assert.rejects(host.wait(transferId,()=>true),{code:'PACKAGE_NOT_SEALED'});
  await assert.rejects(host.wait(transferId,()=>true,true),{code:'PACKAGE_NOT_SEALED'});
  entry.ticket.direction='result';
  await assert.rejects(host.wait(transferId,()=>true),{code:'PACKAGE_NOT_SEALED'});
  assert.equal(await host.wait(transferId,()=>true,true),file);
  entry.state='sealed';
  assert.equal(await host.wait(transferId,()=>true),file);
});

test('verified result has bounded reads, and bad packages expose no artifacts', async () => {
  const root=await mkdtemp(path.join(tmpdir(),'vh3-package-results-'));
  try {
    const target=path.join(root,'result.sealed');
    const attemptId=randomUUID();
    const bindingDigest='a'.repeat(64);
    const payload=randomBytes(1024*1024);
    const files=[{path:'app.bin',size:payload.length,sha256:hash(payload)}];
    const {bytes}=buildResultHeader(attemptId,bindingDigest,files);
    const pack=Buffer.concat([bytes,payload]);
    const ticket={direction:'result',size:pack.length,sha256:hash(pack),attemptId,bindingDigest};
    await writeFile(target,pack);
    let delivered=0;
    const receive=async (entry,parts)=>{
      assert.deepEqual(entry,files[0]);
      const store=createHash('sha256');
      for await(const part of parts){
        assert.ok(part.length<=65536);
        store.update(part);
        delivered+=part.length;
      }
      assert.equal(store.digest('hex'),files[0].sha256);
    };
    await resultPackage(target,ticket,{files},attemptId,receive);
    assert.equal(delivered,payload.length);
    async function noDelivery(){assert.fail('invalid package reached artifact writer');}
    await assert.rejects(resultPackage(target,{...ticket,sha256:'1'.repeat(64)},{files},attemptId,noDelivery),/PACKAGE_DIGEST/);
    await assert.rejects(resultPackage(target,{...ticket,attemptId:randomUUID()},{files},attemptId,noDelivery),/PACKAGE_SIZE/);
    await writeFile(target,pack.subarray(0,-1));
    await assert.rejects(resultPackage(target,ticket,{files},attemptId,noDelivery),/PACKAGE_TRUNCATED/);
    assert.throws(()=>buildResultHeader(attemptId,bindingDigest,[{...files[0],size:B.output+1}]),/PACKAGE_ARTIFACT_LIMIT/);
    assert.throws(()=>buildResultHeader(attemptId,bindingDigest,[...files,{...files[0],path:'APP.bin'}]));
    assert.throws(()=>buildResultHeader(attemptId,bindingDigest,[{...files[0],path:'COM1.txt'}]));
    assert.throws(()=>buildResultHeader(attemptId,bindingDigest,[{...files[0],path:'../bad.bin'}]));
  } finally {await rm(root,{recursive:true,force:true});}
});

test('input reuses the canonical project container and validates all four files', async () => {
  const root=await mkdtemp(path.join(tmpdir(),'vh3-package-input-'));
  try{
    const pack=path.join(root,'input.sealed');
    const payloads=['main.mjs','one.bin','three.bin','two.bin'].map((path,i)=>({path,bytes:randomBytes(i*269+1)}));
    const list=payloads.map(({path,bytes})=>({path,size:bytes.length,sha256:hash(bytes)}));
    const header=Buffer.from(canonical(list));
    const length=Buffer.alloc(4);
    length.writeUInt32BE(header.length);
    const bytes=Buffer.concat([length,header,...payloads.map(x=>x.bytes)]);
    const request={entrypoint:'main.mjs',project:{count:list.length,size:bytes.length,sha256:hash(bytes)}};
    await writeFile(pack,bytes);
    checkInputPackage(pack,request);
    bytes[bytes.length-1]^=0xff;
    await writeFile(pack,bytes);
    assert.throws(()=>checkInputPackage(pack,request),/FILE_DIGEST/);
  } finally {await rm(root,{recursive:true,force:true});}
});
