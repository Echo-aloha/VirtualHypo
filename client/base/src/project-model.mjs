import {deflateRawSync,inflateRawSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {hash,spec,skip} from './request.mjs';
import {canonical,digest,requireThat as need,shape,uuid} from './task-model.mjs';
import {paths,target,wireBudget,deploymentId} from './e-profile.mjs';

export const resources=Object.freeze({
  project:{cpu:1,memoryMiB:256,pids:24,workMiB:32,seconds:60},
  dev:{cpu:1,memoryMiB:512,pids:48,workMiB:64,seconds:120},
  build:{cpu:2,memoryMiB:1024,pids:64,workMiB:128,seconds:300}
});
const suffix={python:/\.py$/,node:/\.(?:js|mjs|cjs)$/,bash:/\.sh$/,c:/\.c$/,cpp:/\.(?:cpp|cc|cxx)$/,make:/^Makefile$/};
const windowsSuffix=Object.freeze({
  powershell:/\.ps1$/i,cmd:/\.(?:cmd|bat)$/i,python:/\.py$/i,node:/\.(?:js|mjs|cjs)$/i,
  dotnet:/\.csproj$/i,c:/\.c$/i,cpp:/\.(?:cpp|cc|cxx)$/i
});
const windowsBuild = new Set(['dotnet','c','cpp']);
export const languages=Object.freeze(Object.keys(suffix));
export const B=Object.freeze({version:2,files:512,input:8388608,header:131072,artifacts:8,output:4194304,
  local:24576,chunk:196608,retentionSeconds:86400,network:'offline',maxSeconds:60});
export const sensitiveRoot=name=>skip(name)||name.startsWith('.')||
  /^(secrets?|tokens?|passwords?|auth|login-information|credentials?|id_rsa|id_ed25519|private[-_]?key|(?:api|access|refresh)[-_]?(?:key|token))(\.|$)|\.(jks|keystore|p8|ppk|der|crt|cer)$/i.test(name)||
  /^(?:mcp_config\.json|private[-_]evidence)$|(?:^|[-_.])(?:backups?|live[-_]candidate)$/i.test(name);
export const excluded=name=>sensitiveRoot(name)||
  /^(build|dist|target|out|coverage|vendor|cache|__pycache__)(\.|$)|\.(pyc|pyo|log|vhdx?|avhdx|sqlite3?|db)$/i.test(name);
export function safeNames(list){
  paths(list);
  need(list.every(x=>x.split('/').every(s=>!excluded(s))),'EXCLUDED_PATH');
}
export const hex=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
export function descriptor(x){
  shape(x,['size','count','sha256']);
  need(Number.isSafeInteger(x.size)&&x.size>=5&&x.size<=B.input+B.header+4&&
    Number.isInteger(x.count)&&x.count>0&&x.count<=B.files&&hex(x.sha256),'PROJECT_LIMIT');
}
export function requestFor(task,project){
  descriptor(project);
  shape(task,['platform','entrypoint','idempotencyKey'],['arguments','timeoutSeconds','artifacts','language','resourceProfile']);
  const {language,resourceProfile,...base}=task;
  const extended=Object.hasOwn(task,'language')||Object.hasOwn(task,'resourceProfile');
  const {idempotencyKey,...t}=spec({...base,timeoutSeconds:task.timeoutSeconds??30},extended);
  if(t.platform==='windows'){
    const validTier=resourceProfile===(windowsBuild.has(language)?'build':'dev') ||
      (['powershell','cmd'].includes(language)&&resourceProfile==='build');
    need(extended && Object.hasOwn(windowsSuffix,language) && windowsSuffix[language].test(t.entrypoint) &&
      validTier,'TOOL_PROFILE');
    need(idempotencyKey&&t.arguments.length<=8&&t.arguments.every(x=>x.isWellFormed()&&Buffer.byteLength(x)<=128)&&
      t.timeoutSeconds<=resources[resourceProfile].seconds&&t.artifacts.length<=B.artifacts,'PROJECT_PROFILE');
    t.artifacts=[...t.artifacts].sort();
    safeNames([t.entrypoint]);
    safeNames(t.artifacts);
    const request={...t,language,resourceProfile,version:2,network:'offline',profile:'windows-tools-offline',
      project,configGeneration:1,resourcePolicyVersion:1};
    return {request,requestDigest:digest(request),idempotencyKey};
  }
  if(extended){
    need(languages.includes(language)&&suffix[language].test(t.entrypoint)&&
      resourceProfile===(['c','cpp','make'].includes(language)?'build':'dev'),'TOOL_PROFILE');
    Object.assign(t,{language,resourceProfile});
  }
  need(idempotencyKey&&t.platform==='linux'&&(extended||t.entrypoint.endsWith('.py'))&&t.arguments.length<=8&&
    t.arguments.every(x=>x.isWellFormed()&&Buffer.byteLength(x)<=128)&&t.timeoutSeconds<=resources[resourceProfile??'project'].seconds&&
    t.artifacts.length<=B.artifacts,'PROJECT_PROFILE');
  t.artifacts=[...t.artifacts].sort();
  safeNames([t.entrypoint]);safeNames(t.artifacts);
  const request={...t,version:2,network:'offline',profile:extended?'linux-tools-offline':'linux-python-offline',project,
    configGeneration:target.configGeneration,resourcePolicyVersion:target.resourcePolicyVersion};
  const requestDigest=digest(request),id='ffffffff-ffff-4fff-8fff-ffffffffffff';
  const owner={controllerEpoch:Number.MAX_SAFE_INTEGER,controllerInstanceId:id};
  const binding={...target,...owner,bootId:id,agentInstanceId:id,attemptId:id,leaseId:id,jobId:id,requestDigest};
  wireBudget({vmId:target.vmId,nodeId:target.nodeId,configGeneration:2,serviceId:id,deploymentId,...owner},
    binding,{request,snapshot:{uploadId:id,requestDigest}},
    {scope:'linux-dev',id,type:'PERMANENT',revision:Number.MAX_SAFE_INTEGER,sha256:'f'.repeat(64)});
  return {request,requestDigest,idempotencyKey};
}
export function readProject(request,read){
  const {project:p}=request;descriptor(p);
  const total=createHash('sha256');
  function take(at,n){
    const b=read(at,n);need(b.length===n,'TRUNCATED');total.update(b);return b;
  }
  const n=take(0,4).readUInt32BE();
  need(n>0&&n<=B.header&&n+4<=p.size,'HEADER_SIZE');
  const raw=take(4,n), list=JSON.parse(raw.toString());
  need(Array.isArray(list)&&list.length===p.count&&raw.equals(Buffer.from(canonical(list))),'MANIFEST');
  let at=4+n,last='';
  for(const f of list){
    shape(f,['path','size','sha256']);
    need(typeof f.path==='string'&&last<f.path&&hex(f.sha256)&&Number.isSafeInteger(f.size)&&
      f.size>=0&&at+f.size<=p.size,'FILE_SIZE');last=f.path;
    const h=createHash('sha256');
    for(let done=0;done<f.size;done+=B.chunk)h.update(take(at+done,Math.min(B.chunk,f.size-done)));
    need(h.digest('hex')===f.sha256,'FILE_DIGEST');at+=f.size;
  }
  safeNames(list.map(x=>x.path));
  need(at===p.size&&at-4-n<=B.input&&list.some(x=>x.path===request.entrypoint)&&
    total.digest('hex')===p.sha256,'PROJECT_DIGEST');
  return list;
}
export function block(offset,bytes,unit=B.chunk){
  return {offset,index:offset/unit,length:bytes.length,sha256:hash(bytes),data:bytes.toString('base64')};
}
// Adaptive framing changes neither the on-disk grid nor the recovery cursor.
// One raw block at offset zero gives mixed content a cheap first checkpoint.
export const batch=8;
export function packet(offset,bytes,unit=B.chunk){
  if(offset>0&&bytes.length>unit&&bytes.length<=batch*unit){
    const raw=deflateRawSync(bytes,{level:1});
    if(raw.length<=unit)return {...block(offset,raw,unit),codec:'deflate',length:bytes.length,sha256:hash(bytes)};
  }
  return block(offset,bytes.subarray(0,unit),unit);
}
export function unframe(value,size,unit=B.chunk){
  shape(value,['offset','index','length','sha256','data'],['codec']);
  if(Object.hasOwn(value,'codec')){
    const {offset,index,length,data,sha256}=value;
    need(value.codec==='deflate'&&Number.isSafeInteger(offset)&&Number.isSafeInteger(index)&&
      offset===index*unit&&offset>0&&length===Math.min(batch*unit,size-offset)&&length>unit&&
      typeof data==='string'&&data.length<=4*Math.ceil(unit/3),'BATCH_SIZE');
    const wire=Buffer.from(data,'base64');
    need(wire.length<=unit&&wire.toString('base64')===data,'BATCH_ENCODING');
    const {buffer,engine}=inflateRawSync(wire,{maxOutputLength:length,info:true});
    need(engine.bytesWritten===wire.length&&buffer.length===length&&hash(buffer)===sha256,'BLOCK_DIGEST');
    return buffer;
  }
  const {offset,index,length,data,sha256}=value;
  need(Number.isSafeInteger(index)&&Number.isSafeInteger(offset)&&index>=0&&offset===unit*index&&length>0&&
    length===Math.min(size-offset,unit)&&typeof data==='string'&&data.length===4*Math.ceil(length/3),'BLOCK_SIZE');
  const b=Buffer.from(data,'base64');
  need(b.length===length&&b.toString('base64')===data&&hash(b)===sha256,'BLOCK_DIGEST');
  return b;
}
export function projectInput(request,link){
  shape(link,['uploadId','requestDigest']);
  const {version,network,profile,configGeneration,resourcePolicyVersion,project,...task}=request;
  const built=requestFor({...task,idempotencyKey:'readback'},project);
  need(uuid(link.uploadId)&&digest(request)===built.requestDigest&&link.requestDigest===built.requestDigest,'PROJECT_BINDING');
  return {request,snapshot:link};
}
