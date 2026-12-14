import {spawn} from 'node:child_process';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {open, mkdtemp, unlink, rmdir, link, statfs} from 'node:fs/promises';
import {openSync, readSync, closeSync, lstatSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import { canonical, requireThat as need, uuid } from './task-model.mjs';
import {B,block,hex,readProject,safeNames} from './project-model.mjs';

const dotnet=fileURLToPath(new URL('../runtime/dotnet.exe',import.meta.url));
const dll=fileURLToPath(new URL('../adapter/VirtualHypo.Windows.dll',import.meta.url));
const zero='00000000-0000-0000-0000-000000000000';
const secretEnv=()=>Object.fromEntries(Object.entries(process.env)
  .filter(([key])=>!['VH3_WINDOWS_DOMAIN_TOKEN','NODE_OPTIONS','NODE_PATH'].includes(key.toUpperCase())));
const guid=value=>value?.length===32?value.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5'):value;
const piece=65536;
const packagePath=(root,id)=>path.join(root,id.replaceAll('-','')+'.sealed');

function transport(args){
  return spawn(dotnet,[dll,...args],{windowsHide:true,env:secretEnv(),stdio:['pipe','pipe','pipe']});
}

export function issueTicket(binding,live,{taskId,requestId,packageId,attemptId=zero,direction,size,sha256,bindingDigest,acceptance}){
  const {vmId,deploymentId,nodeId}=binding;
  return {vmId,deploymentId,nodeId,environmentId:guid(live.environmentId),bootId:live.bootId,sessionId:guid(live.sessionId),
    agentId:live.agentInstanceId,generation:live.generation,requestId,taskId,packageId,transferId:randomUUID(),attemptId,
    direction,size,sha256,bindingDigest,expires:Date.now()+55000,...(acceptance?{acceptance}:{})};
}

export class WindowsStreamHost {
  constructor(root,clientSid){
    this.root=path.join(root,'package-streams');
    this.transfers=new Map();
    this.closed=false;
    this.ready=false;
    this.child=transport(['package-host',clientSid]);
    this.child.stderr.resume(); // do not persist exception text from a privileged subprocess
    this.child.stdin.on('error',()=>this.stop());
    this.exit=new Promise(resolve=>{
      this.child.once('error',()=>{this.fail();resolve();});
      this.child.once('close',()=>{this.fail();resolve();});
    });
    const lines=createInterface({input:this.child.stdout,crlfDelay:Infinity});
    lines.on('line',line=>{
      try {
        need(line.length<=8192,'PACKAGE_HOST_REPLY');
        const {id,state,code,trace}=JSON.parse(line);
        if(id===zero&&state==='ready'){this.ready=true;return;}
        const item=this.transfers.get(id);
        if(item){
          need(['ready','connected','failed','sealed','rejected'].includes(state),'PACKAGE_HOST_REPLY');
          item.state=state;
          if(state==='connected')item.authenticatedAtMs=Math.round(performance.now()-item.registeredAt);
          if(['failed','sealed','rejected'].includes(state)){
            item.terminalAtMs=Math.round(performance.now()-item.registeredAt);
            item.observedTerminal=state;
          }
          if(state==='failed'||state==='rejected')item.code=code;
          if(item.ticket.acceptance&&typeof trace==='string'&&trace.length<=6144)item.nativeTrace=JSON.parse(trace);
        }
      } catch { this.stop(); }
    });
  }
  fail(){
    this.closed=true;
    this.ready=false;
    for(const t of this.transfers.values())if(t.state!=='sealed')t.state='failed';
  }
  stop(){
    this.fail();
    this.child.stdin.end();
  }
  async close(){
    this.stop();
    const closed=await Promise.race([this.exit.then(()=>true),sleep(6000).then(()=>false)]);
    if(!closed){this.child.kill();await this.exit;}
  }
  async initialized(){
    for(let i=0;i<40&&!this.ready&&!this.closed;i++)await sleep(50);
    need(this.ready&&!this.closed,'PACKAGE_HOST_UNAVAILABLE');
  }
  register(action,ticket,key=randomBytes(32).toString('hex')){
    need(this.ready&&!this.closed&&!this.transfers.has(ticket.transferId),'PACKAGE_HOST_UNAVAILABLE');
    for(const [id,v] of this.transfers)if(v.state!=='ready'&&v.ticket.expires<Date.now())this.transfers.delete(id);
    need(this.transfers.size<64,'PACKAGE_HOST_BUSY');
    const item={ticket,key,state:'arming',registeredAt:performance.now()};
    this.transfers.set(ticket.transferId,item);
    this.child.stdin.write(JSON.stringify({action,ticket,key})+'\n');
    return {ticket,key};
  }
  status(id){
    const entry=this.transfers.get(id);
    return entry?{state:entry.state,code:entry.code??null,
      ...(entry.ticket.acceptance?{authenticatedAtMs:entry.authenticatedAtMs??null,
        terminalAtMs:entry.terminalAtMs??null,observedTerminal:entry.observedTerminal??null,
        nativeTrace:entry.nativeTrace??null}:{})}:{state:'missing'};
  }
  remove(id){
    this.transfers.delete(id);
    return unlink(this.file(id)).catch(error=>{if(error.code!=='ENOENT')throw error;});
  }
  file(id){
    need(uuid(id),'PACKAGE_TRANSFER');
    return packagePath(this.root,id);
  }
  cancel(id){
    const entry=this.transfers.get(id);
    if(entry && !this.closed && !['failed','sealed'].includes(entry.state))
      this.child.stdin.write(JSON.stringify({action:'cancel',ticket:entry.ticket,key:''})+'\n');
  }
  cancelAll(){
    for(const id of this.transfers.keys())this.cancel(id);
  }
  async wait(id,live,verifyLocalResult=false){
    const entry=this.transfers.get(id);
    need(entry,'PACKAGE_TRANSFER');
    try {
      while(entry.state==='arming'||entry.state==='ready'){
        need(live()&&entry.ticket.expires>Date.now()&&!this.closed,'PACKAGE_SESSION_CLOSED');
        await sleep(40);
      }
      // The terminal receiver can have sealed the checked local file even if
      // the connection carrying its ACK broke. The business caller revalidates it.
      need(live()&&(entry.state==='sealed'||verifyLocalResult&&entry.ticket.direction==='result'&&entry.state==='failed'&&
        lstatSync(this.file(id),{throwIfNoEntry:false})?.isFile()),'PACKAGE_NOT_SEALED');
      return this.file(id);
    } finally {this.cancel(id);}
  }
}

export function resultPackageId(attemptId,bindingDigest){
  const hash=createHash('sha256').update('VH3-Windows/result/v1/'+attemptId+'/'+bindingDigest).digest('hex');
  return guid(hash.slice(0,12)+'4'+hash.slice(13,16)+'8'+hash.slice(17,32));
}

export async function spoolPackage(file,parts,limit,live){
  const free=await statfs(path.dirname(file));
  need(free.bavail*free.bsize>=128*1024**2,'PACKAGE_SPOOL_CAPACITY');
  const handle=await open(file,'wx',0o600);
  const hash=createHash('sha256');
  let size=0,complete=false;
  try {
    for await(const bytes of parts){
      need(live()&&bytes.length<=B.header+4&&size+bytes.length<=limit,'PACKAGE_SPOOL_LIMIT');
      need((await handle.write(bytes)).bytesWritten===bytes.length,'PACKAGE_SPOOL_WRITE');
      hash.update(bytes);
      size+=bytes.length;
    }
    need(size>=5&&live(),'PACKAGE_SPOOL_EMPTY');
    await handle.sync();
    complete=true;
    return {size,sha256:hash.digest('hex')};
  } finally {
    await handle.close();
    if(!complete)await unlink(file);
  }
}

export function checkInputPackage(file,request){
  const s=lstatSync(file,{bigint:true});
  need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.size===BigInt(request.project.size)&&
    realpathSync(file).toLowerCase()===file.toLowerCase(),'PACKAGE_FILE');
  const fd=openSync(file,'r');
  try{
    readProject(request,(at,n)=>{
      const buf=Buffer.alloc(n);
      need(readSync(fd,buf,0,n,at)===n,'PACKAGE_TRUNCATED');
      return buf;
    });
  }finally{closeSync(fd);}
}

export async function clientTransfer(permit,source,destination,fixture,diagnostic,observeExit=false){
  const args=['package-client',...(destination?[destination]:[])];
  const {ticket,key}=permit;
  const child=transport(args);
  let stderr='';
  if(diagnostic){
    child.stderr.setEncoding('utf8').on('data',data=>{stderr=(stderr+data).slice(-160);});
  }else child.stderr.resume();
  child.stdout.resume();
  let onExit;
  const exit=observeExit&&new Promise(resolve=>{onExit=resolve;});
  const closed=new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('close',(code,signal)=>{
      if(diagnostic){
        const last=stderr.trim().split(/\r?\n/).at(-1)??'';
        diagnostic.exitCode=code;
        diagnostic.signal=signal;
        diagnostic.closeObserved=true;
        diagnostic.nativeClass=/^(?:[A-Za-z][A-Za-z0-9]{0,47}Exception|SOCKET:[0-9]{1,6})$/.test(last)?last:null;
      }
      if(code===0)resolve();
      else reject(Object.assign(Error('PACKAGE_CLIENT_FAILED'),{code:'PACKAGE_CLIENT_FAILED'}));
      onExit?.();
    });
  });
  const control=Buffer.from(JSON.stringify({action:'client',ticket,key,...(fixture?{fixture}:{})}));
  const length=Buffer.alloc(4);length.writeUInt32BE(control.length);
  const stream=Readable.from((async function*(){
    yield length;
    yield control;
    if(!source)return;
    if(!diagnostic){yield* source;return;}
    diagnostic.stdinPayloadBytes=0;
    for await(const bytes of source){
      diagnostic.stdinPayloadBytes+=bytes.length;
      yield bytes;
    }
  })());
  try {await Promise.all([pipeline(stream,child.stdin),closed]);}
  finally{
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    if(observeExit)await Promise.race([exit,sleep(1000,undefined,{ref:false})]);
  }
}
export async function waitTicket(send,permit){
  while(permit.ticket.expires>Date.now()){
    const status=await send({action:'streamStatus',transferId:permit.ticket.transferId});
    if(status.state==='ready')return;
    need(status.state==='arming','PACKAGE_NOT_ARMED');
    await sleep(45);
  }
  need(false,'PACKAGE_EXPIRED');
}

export async function importInput(projects,id,file,request,live){
  checkInputPackage(file,request);
  const stream=await open(file,'r');
  try {
    for(let at=0;at<request.project.size;at+=B.local){
      need(live(),'PACKAGE_SESSION_CLOSED');
      const buf=Buffer.alloc(Math.min(B.local,request.project.size-at));
      need((await stream.read(buf,0,buf.length,at)).bytesRead===buf.length,'PACKAGE_TRUNCATED');
      // Preserve the existing project schema. This is local spool persistence, not a public chunk RPC.
      projects.local({action:'put',uploadId:id,block:block(at,buf,B.local)},true);
    }
  } finally {await stream.close();}
}

export async function resultPackage(file,ticket,result,attemptId,writeFile,expectedDigest=ticket.bindingDigest){
  const {bytes:expected,entries}=buildResultHeader(attemptId,ticket.bindingDigest,result.files);
  const end=expected.length+entries.reduce((m,x)=>m+x.size,0);
  need(ticket.direction==='result'&&ticket.attemptId===attemptId&&end===ticket.size&&
    ticket.bindingDigest===expectedDigest,'PACKAGE_SIZE');
  const stream=await open(file,'r');
  try{
    const h=createHash('sha256');
    async function read(at,n){
      const buf=Buffer.alloc(n);
      need((await stream.read(buf,0,n,at)).bytesRead===n,'PACKAGE_TRUNCATED');
      return buf;
    }
    const actual=await read(0,expected.length);
    need(actual.equals(expected),'PACKAGE_HEADER');
    h.update(actual);
    let offset=actual.length;
    const locations=[];
    for(const entry of entries) {
      const fileHash=createHash('sha256');
      locations.push(offset);
      for await (const buf of chunks(offset,entry.size)) {
        h.update(buf);
        fileHash.update(buf);
      }
      need(fileHash.digest('hex')===entry.sha256,'PACKAGE_ARTIFACT_DIGEST');
      offset+=entry.size;
    }
    need(offset===ticket.size&&(await stream.stat()).size===offset&&h.digest('hex')===ticket.sha256,'PACKAGE_DIGEST');
    for(const [i,entry] of entries.entries())await writeFile(entry,chunks(locations[i],entry.size));

    async function* chunks(at,size){
      for(let done=0;done<size;done+=piece)yield await read(at+done,Math.min(piece,size-done));
    }
  } finally{await stream.close();}
}

export async function withDownloadedPackage(send,permit,consume){
  const scratch=await mkdtemp(path.join(tmpdir(),'vh3-package-'));
  const file=path.join(scratch,'result.sealed');
  try {
    await waitTicket(send,permit);
    await clientTransfer(permit,null,file);
    return await consume(file);
  } finally {
    for(const item of [file,file+'.partial'])await unlink(item).catch(e=>{if(e.code!=='ENOENT')throw e;});
    await rmdir(scratch);
  }
}

export async function persistArtifact(output,entry,source){
  const temp=output+'.'+randomUUID()+'.part';
  let f;
  try {
    f=await open(temp,'wx',0o600);
    const hash=createHash('sha256');
    for await(const piece of source){
      need((await f.write(piece)).bytesWritten===piece.length,'SHORT_WRITE');
      hash.update(piece);
    }
    need((await f.stat()).size===entry.size&&hash.digest('hex')===entry.sha256,'PACKAGE_ARTIFACT_SIZE');
    await f.sync();
    await f.close();f=null;
    await link(temp,output);
  } finally {
    await f?.close();
    await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});
  }
}

export function buildResultHeader(attemptId,bindingDigest,files){
  need(uuid(attemptId)&&hex(bindingDigest)&&Array.isArray(files)&&files.length<=B.artifacts,'PACKAGE_MANIFEST');
  safeNames(files.map(f=>f.path));
  const entries=files.filter(f=>!f.missing).map(({path,size,sha256})=>({path,size,sha256}));
  need(entries.every(f=>Number.isSafeInteger(f.size)&&f.size>=0&&hex(f.sha256))&&
    entries.reduce((m,x)=>m+x.size,0)<=B.output,'PACKAGE_ARTIFACT_LIMIT');
  const metadata=Buffer.from(canonical({version:1,kind:'result',attemptId,bindingDigest,files:entries}));
  need(metadata.length<=B.header,'PACKAGE_HEADER');
  const prefix=Buffer.alloc(4);prefix.writeUInt32BE(metadata.length);
  return {bytes:Buffer.concat([prefix,metadata]),entries};
}
