import fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
const lab=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'perf-')));
const input={platform:'windows',project:true,source:lab,language:'node',resourceProfile:'dev',
  entrypoint:'main.js',idempotencyKey:'perf-303'};
const results=[];
try{
  process.env.VH3_WORKSPACE_ROOT=path.dirname(lab);
  for(let i=0;i<32;i++)await fs.writeFile(path.join(lab,i?i+'.bin':'main.js'),Buffer.alloc(32768,i));
  for(const role of ['windows','linux','client']){
    for(const version of (role==='linux'?['current','prior']:['prior','current'])){
      const {captureProject}=await import('./'+version+'/'+role+'/project-client.mjs');
      const start=performance.now();
      const captured=await captureProject(input);
      let bytes=0;
      for await(const chunk of captured.chunks())bytes+=chunk.length;
      assert.equal(bytes,captured.descriptor.size);
      results.push({version,role,ms:Math.round(performance.now()-start),bytes,sha256:captured.descriptor.sha256});
    }
  }
  assert.equal(new Set(results.map(r=>r.sha256)).size,1);
  console.log(results.map(r=>[r.role,r.version,r.ms]));
  await fs.writeFile('performance.json',JSON.stringify(results));
}finally{await fs.rm(lab,{recursive:true,force:true});}
