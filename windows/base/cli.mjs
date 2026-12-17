#!/usr/bin/env node
import fs from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { projectCall, projectDownload, downloadWindowsArtifacts, nodes, submit, lookup, call, windowsSessionControl } from './src/access.mjs';
import { ownerPolicy, scopeFromEnv } from './src/service-config.mjs';

const [command,arg,id,...extra]=process.argv.slice(2);
try {
  const projectPlatform=scopeFromEnv()==='windows-dev'?'windows':'linux';
  let data;
  if (command==='nodes' && arg===undefined) data=await nodes();
  else if (command==='node' && arg && !id) data=await call(arg,'nodeStatus');
  else if (command==='harness-gate') {
    const { runCliGateCommand } = await import('./src/harness-gate.mjs');
    data = await runCliGateCommand({
      argv: [arg, id, ...extra],
      role: projectPlatform,
      readOwnerPolicy: ownerPolicy
    });
  }
  else if(command==='harness-session'&&arg&&!extra.length&&((arg==='prepare'&&!id)||(['keep','release','reset'].includes(arg)&&id)))
    data=await windowsSessionControl(arg,id);
  else if(command==='submit'&&arg&&!extra.length&&(!id||id==='--wait')){
    const started=performance.now();
    const input=JSON.parse(await fs.readFile(arg,'utf8'));
    data=await submit(input);
    if(id==='--wait'){
      const {observe}=await import('./src/dev-policy.mjs');
      const {jobId,transfer}=data;
      const submitted=performance.now();
      try{
        const result=await observe(()=>lookup(input.platform,jobId,'result',input.source),()=>call(input.platform,'nodeStatus'),1200);
        const completed=performance.now();
        data={...result,transfer,clientTimingMs:{submissionMs:Math.round(submitted-started),
          observationMs:Math.round(completed-submitted),totalMs:Math.round(completed-started)}};
      }
      catch(e){e.diagnostic={jobId,cause:e.diagnostic};throw e;}
    }
  }
  else if(command==='collect'&&arg&&id&&!extra.length){
    const {collect}=await import('./src/project-client.mjs');
    const job=await lookup(projectPlatform,arg);
    data=await collect(job,id,projectDownload,projectCall,job.projectStream===1?downloadWindowsArtifacts:undefined);
  }
  else if(command==='release'&&arg&&id&&!extra.length){
    // Caller opts in only after saving the complete output tree outside VH.
    const {deliveryAck}=await import('./src/project-client.mjs');
    data=await projectCall(await deliveryAck(await lookup(projectPlatform,arg),id));
  }
  else if(command==='storage'&&!id)data=await projectCall({action:'storage',after:Number(arg??0)});
  else if(command==='abandon'&&arg&&!id)data=await projectCall({action:'abandon',id:arg});
  else if(command==='upload'&&arg&&!id)data=await projectCall({action:'status',uploadId:arg});
  else if(command==='artifact'&&arg&&id&&extra.length===1){
    data=await projectDownload(arg,id,extra[0]);
    const job=await lookup(projectPlatform,arg);
    if(job.temporaryProject&&job.result.files.filter(f=>!f.missing).length===1){
      const {name:path,size,sha256}=data;
      data.delivery=await projectCall({action:'release',id:arg,resultDigest:job.resultDigest,
        receiptDigest:job.receiptDigest??job.lateCleanup?.receiptDigest,delivered:[{path,size,sha256}]});
    }
  }
  else if(command==='wait' && arg && id && extra.length<=2){
    const {observe}=await import('./src/dev-policy.mjs');
    data=await observe(()=>lookup(arg,id,'result',extra[1]),()=>call(arg,'nodeStatus'),Number(extra[0]??1200));
  }
  else if(command==='result'&&arg&&id&&extra.length===1)data=await lookup(arg,id,'result',extra[0]);
  else if (['result','cancel'].includes(command) && !extra.length) data=await lookup(arg,id,command);
  else throw new Error('Usage: vh3 nodes | node PLATFORM | submit JOB.json [--wait] | storage [cursor] | collect JOB_ID ABSOLUTE_EMPTY_DIR | release JOB_ID ABSOLUTE_SAVED_DIR | abandon JOB_ID | upload UUID | artifact JOB_ID RELATIVE_NAME ABSOLUTE_DEST | result PLATFORM ID [PROJECT_DIR] | cancel PLATFORM ID | wait PLATFORM ID [seconds] [PROJECT_DIR]');
  process.stdout.write(JSON.stringify(data)+'\n');
} catch (e) {
  process.stderr.write(JSON.stringify({code:e.code??e.name,message:e.message,diagnostic:e.diagnostic,dispatchable:false})+'\n');
  process.exitCode=1;
}
