// Run against each rendered role, with a fresh scratch directory and synthetic data only.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
const lab=await fs.realpath(await fs.mkdtemp(path.join(process.env.VH_BUILD||tmpdir(),'vh303-')));
const scope=path.join(lab,'work');
const root=path.join(scope,'project');
const sibling=path.join(scope,'新项目');
const outside=scope+'-other';
const sensitive=['.SsH','CrEdenTials','tokens','private-evidence','.aws','secret.json',
  'app_Backups','app-live-candidate','private_key','api-token','mcp_config.json'];
const good=path.join(root,'build','ordinary');
const file='main.js';
const task={platform:'windows',project:true,language:'node',resourceProfile:'dev',
  entrypoint:file,idempotencyKey:'capture-303'};
const prior=process.env.VH3_WORKSPACE_ROOT;
const report=[];
const open=fs.open;
async function sample(dir){
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,file),'sample');
}
try{
  process.env.VH3_WORKSPACE_ROOT=scope;
  for(const dir of [outside,good,root,...sensitive.map(n=>path.join(root,n,'src'))])
    await sample(dir);
  await fs.symlink(outside,path.join(root,'link'),process.platform==='win32'?'junction':'dir');
  await fs.link(path.join(outside,file),path.join(root,'alias.js'));
  for(const role of ['windows','linux','client']){
    const {captureProject}=await import('./'+role+'/project-client.mjs');
    const capture=(source,include=[file])=>captureProject({...task,source,include});
    const start=performance.now();
    const normal=await captureProject({...task,source:good});
    const hash=createHash('sha256');
    for await(const part of normal.chunks())hash.update(Buffer.from(part.data,'base64'));
    assert.equal(hash.digest('hex'),normal.descriptor.sha256);
    assert.equal((await capture(root)).descriptor.count,1);
    // New projects in the same development area require no process or config change.
    await sample(sibling);
    const [a,b]=await Promise.all([capture(root),capture(sibling)]);
    assert.equal(a.descriptor.sha256,b.descriptor.sha256);
    const ms=Math.round(performance.now()-start);
    let opens=0,denied=0;
    fs.open=async (...args)=>{opens++;return open(...args);};
    for(const source of [scope,outside]){
      await assert.rejects(captureProject({...task,source,VH3_WORKSPACE_ROOT:lab}),{code:'OUTSIDE_WORKSPACE'});
      denied++;
    }
    for(const name of sensitive){
      const dir=path.join(root,name);
      for(const source of [dir,dir+path.sep+'.'+path.sep+'src']){
        await assert.rejects(capture(source),{code:'UNSAFE_SOURCE_ROOT'});
        denied++;
      }
    }
    for(const source of [outside,root+path.sep+'..'+path.sep+'work-other',path.join(root,'link'),path.parse(root).root]){
      await assert.rejects(capture(source),/OUTSIDE_WORKSPACE|SOURCE_REQUIRED|UNSAFE_OBJECT|REPARSE_OR_UNAVAILABLE|DRIVE_ROOT/);
      denied++;
    }
    if(process.platform==='win32'){
      for(const source of [root+'\\.ssh.\\src','\\\\?\\'+good,root+'\\credentials \\src',root+'\\tokens:stream']){
        await assert.rejects(capture(source),{code:'SOURCE_REQUIRED'});
        denied++;
      }
    }
    await assert.rejects(capture(root,[file,'alias.js']),{code:'UNSAFE_OBJECT'});
    await assert.rejects(capture(root,[file,'link/'+file]),/UNSAFE_OBJECT|REPARSE_OR_UNAVAILABLE/);
    for(const rel of ['private-evidence/src/main.js','api-token/src/main.js','app_Backups/src/main.js',
      'app-live-candidate/src/main.js','mcp_config.json','signing.ppk','image.vhdx','access_token.json']){
      await assert.rejects(capture(root,[file,rel]),/EXCLUDED_PATH|PROFILE_PATH/);
      denied++;
    }
    fs.open=open;
    assert.equal(opens,0);
    report.push({role,projects:2,ms,denied:denied+2,opens,sha256:normal.descriptor.sha256});
  }
  assert.equal(new Set(report.map(x=>x.sha256)).size,1);
  console.log(JSON.stringify(report));
  await fs.writeFile(path.join(process.env.VH_OUT||process.cwd(),'capture.json'),JSON.stringify(report));
}finally{
  fs.open=open;
  if(prior===undefined)delete process.env.VH3_WORKSPACE_ROOT;else process.env.VH3_WORKSPACE_ROOT=prior;
  await fs.rm(lab,{recursive:true,force:true});
}
