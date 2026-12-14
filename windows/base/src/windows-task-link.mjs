import net from 'node:net';
import {createHmac, randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import { B, block, unframe } from './project-model.mjs';
import { requireThat as need, shape } from './task-model.mjs';
import {issueTicket,resultPackage,resultPackageId,spoolPackage} from './windows-file-stream.mjs';

const endpoint = '\\\\.\\pipe\\VirtualHypoV3.Windows.Adapter.Tasks';
const maxFrame = 512 * 1024;
const chunk = 65536;
const emptyAttempt = '00000000-0000-0000-0000-000000000000';

function requireMac(key, text, received) {
  const expected = createHmac('sha256',key).update(text,'ascii').digest();
  need(typeof received==='string' && /^[a-f0-9]{64}$/i.test(received) &&
    timingSafeEqual(expected,Buffer.from(received,'hex')),'WINDOWS_ADAPTER_AUTH','PEER');
}

function decode(bytes) {
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}

function decodeBody(encoded) {
  need(typeof encoded==='string' && encoded.length<=maxFrame*2,'WINDOWS_ADAPTER_FRAME','PEER');
  const bytes = Buffer.from(encoded,'base64');
  need(bytes.toString('base64')===encoded,'WINDOWS_ADAPTER_ENCODING','PEER');
  return decode(bytes);
}

async function exchange(key, command, timeout = 11000) {
  const socket = net.createConnection(endpoint);
  socket.on('error',()=>{}); // Pending reads and connect propagate the failure.
  const opened = once(socket,'connect');
  const chunks = socket.iterator({destroyOnReturn:false});
  let buffer = Buffer.alloc(0);
  const timer = setTimeout(()=>socket.destroy(Object.assign(new Error('Windows adapter deadline'),{code:'DEADLINE'})),
    Math.min(timeout,11000));
  async function take(length) {
    while(buffer.length<length){
      const {value,done}=await chunks.next();
      need(!done,'WINDOWS_ADAPTER_EOF','PEER');
      buffer=Buffer.concat([buffer,value]);
      need(buffer.length<=maxFrame+4,'WINDOWS_ADAPTER_FRAME','PEER');
    }
    const bytes=buffer.subarray(0,length);
    buffer=buffer.subarray(length);
    return bytes;
  }
  async function receive() {
    const length=(await take(4)).readUInt32BE();
    need(length>0&&length<=maxFrame,'WINDOWS_ADAPTER_FRAME','PEER');
    return decode(await take(length));
  }
  function send(value) {
    const bytes=Buffer.from(JSON.stringify(value));
    need(bytes.length<=maxFrame,'WINDOWS_ADAPTER_FRAME','PEER');
    const header=Buffer.alloc(4);
    header.writeUInt32BE(bytes.length);
    socket.write(Buffer.concat([header,bytes]));
  }
  try {
    await opened;
    const nonce=randomUUID();
    send({nonce});
    const challenge=await receive();
    shape(challenge,['nonce','challenge']);
    need(challenge.nonce===nonce,'WINDOWS_ADAPTER_CHALLENGE','PEER');
    requireMac(key,'VH3-WindowsAdapter/ready/'+nonce,challenge.challenge);
    send(command);
    const response=await receive();
    shape(response,['body','mac']);
    requireMac(key,'VH3-WindowsAdapter/result/'+nonce+'/'+response.body,response.mac);
    const reply=decodeBody(response.body);
    shape(reply,['requestId','agentInstanceId','generation','attempt','payload']);
    need(reply.requestId===nonce && reply.agentInstanceId===command.agentInstance &&
      reply.generation===command.generation && reply.attempt===command.attempt,'WINDOWS_ADAPTER_BINDING','PEER');
    shape(reply.payload,['state','data']);
    return {status:reply.payload.state,meta:reply.payload.data?decodeBody(reply.payload.data):null};
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}

export function windowsTaskLink(key, session, projects, streaming) {
  function send(op, attempt, value=null, timeout) {
    const payload=value===null?'':Buffer.from(JSON.stringify(value)).toString('base64');
    return exchange(key,{op,attempt,payload,generation:session.generation,agentInstance:session.agentInstance},timeout);
  }
  const inFlight=new Map();
  function find(uploadId){
    const p=projects.packageInput(uploadId);
    return {taskId:p.meta.taskId,requestId:p.meta.streamRequestId,packageId:p.meta.packageId,
      bindingDigest:p.requestDigest,size:p.request.project.size,sha256:p.request.project.sha256};
  }
  function remaining(end){
    const ms=Math.floor(end-performance.now());
    need(ms>0,'RECONCILIATION_DEADLINE','PEER');
    return Math.min(11000,ms);
  }
  async function transfer(fields,attempt,active,source,acceptFile,input=null,testSession=null,diagnose,requireTerminalAck=false,end=Infinity){
    const host=streaming.host();
    const permit=()=>({ticket:issueTicket(streaming.binding,testSession??streaming.live(),fields),key:randomBytes(32).toString('hex')});
    const chain={host:permit(),guest:permit(),supervisor:permit(),input};
    const {transferId}=chain.host.ticket;
    const started=diagnose&&performance.now();
    const trace=diagnose&&{direction:fields.direction,packageId:fields.packageId,
      transfers:{controllerAdapter:transferId,adapterAgent:chain.guest.ticket.transferId,
        agentSupervisor:chain.supervisor.ticket.transferId},timingMs:{}};
    function stage(name){
      if(!trace)return;
      trace.stage=name;
      trace.timingMs[name]=Math.round(performance.now()-started);
      diagnose(trace);
    }
    need(inFlight.size===0&&active(),'TRANSFER_PAUSED');
    inFlight.set(fields.packageId,{transferId,attempt,task:fields.taskId});
    try{
      stage(source?'controller-spool':'arm-control');
      if(source){
        const sealed=await spoolPackage(host.file(transferId),source,4+B.header+B.input,active);
        need(sealed.size===fields.size&&sealed.sha256===fields.sha256,'PACKAGE_INPUT_CHANGED');
      }
      need(active(),'TRANSFER_PAUSED');
      stage('arm-control');
      const response=await send('package-arm',attempt,chain,remaining(end));
      need(response.status==='ARMED'&&active(),'PACKAGE_ARM_FAILED');
      host.register('adapter',chain.host.ticket,chain.host.key);
      stage('wait-for-stream');
      const sealed=await host.wait(transferId,active,Boolean(acceptFile)&&!requireTerminalAck);
      if(trace)trace.hostState=host.status(transferId).state;
      stage('terminal-check');
      if(requireTerminalAck)need(trace.hostState==='sealed','PACKAGE_DIAGNOSTIC_ACK_UNCONFIRMED');
      if(acceptFile)await acceptFile(sealed,chain.host.ticket);
      stage('complete');
    }catch(error){
      if(trace){
        const status=host.status(transferId);
        trace.hostState=status.state;
        trace.native=status.nativeTrace??null;
        trace.hostCode=typeof status.code==='string'&&/^(?:[A-Z][A-Z0-9_]{1,63}|[A-Za-z][A-Za-z0-9]{0,47}Exception)$/.test(status.code)
          ?status.code:null;
      }
      try{await send('package-cancel',attempt,{packageId:fields.packageId},remaining(end));}catch{}
      throw error;
    }finally{
      inFlight.delete(fields.packageId);
      host.cancel(transferId);
      try{
        await host.remove(transferId);
        if(trace)trace.cleanup='REMOVED';
      }catch(error){
        if(trace)trace.cleanup='UNCONFIRMED';
        throw error;
      }
    }
  }
  return {
    identity(){return send('identity',emptyAttempt);},
    validationInput(session,fields,input,source,active,diagnose,requireTerminalAck){
      need(fields.acceptance&&fields.direction==='input','PACKAGE_ACCEPTANCE_TICKET');
      return transfer(fields,fields.acceptance.runId,active,source,null,input,session,diagnose,requireTerminalAck);
    },
    validationOffer(acceptance,packageId){
      return send('package-validation-result',acceptance.runId,{acceptance,packageId});
    },
    validationResult(session,fields,receive,active,diagnose,requireTerminalAck){
      need(fields.acceptance&&fields.direction==='result','PACKAGE_ACCEPTANCE_TICKET');
      return transfer(fields,fields.acceptance.runId,active,null,receive,null,session,diagnose,requireTerminalAck);
    },
    validationClear(acceptance){
      return send('package-validation-clear',acceptance.runId,{acceptance,packageId:acceptance.runId});
    },
    async upload(jobId,input,active){
      if(streaming){
        const id=input.snapshot.uploadId, fields=find(id);
        need(jobId===id&&fields.bindingDigest===input.snapshot.requestDigest,'PACKAGE_TASK_BINDING');
        const row=projects.row(id);
        if(row.phase==='GUEST_SEALED')return; // durable original terminal acknowledgement
        await transfer({...fields,direction:'input'},emptyAttempt,active,projects.packageBytes(id,active),null,
          {entrypoint:input.request.entrypoint,descriptor:input.request.project});
        need(active()&&projects.run("UPDATE uploads SET phase='GUEST_SEALED' WHERE id=? AND job=? AND phase IN ('QUEUED','UPLOADING')",id,id).changes===1,
          'PACKAGE_INPUT_STATE');
        return;
      }
      const project=input.request.project;
      await projects.upload(jobId,input,session.owner,async ({action,binding,block:part})=>{
        const transferId=binding.uploadId;
        let response;
        if(action==='put'){
          const bytes=unframe(part,project.size);
          for(let at=0;at<bytes.length;at+=chunk){
            need(active(),'TRANSFER_PAUSED');
            const data=bytes.subarray(at,at+chunk);
            response=await send('put',emptyAttempt,{transferId,offset:part.offset+at,data:data.toString('base64')});
            need(response.status==='RECEIVING'&&response.meta.offset>=part.offset+at+data.length,
              'WINDOWS_UPLOAD_REPLY','PEER');
          }
        }else response=await send('begin',emptyAttempt,{transferId,descriptor:project});
        need(response?.status==='RECEIVING'&&Number.isSafeInteger(response.meta?.offset)&&
          response.meta.offset>=0&&response.meta.offset<=project.size,'WINDOWS_UPLOAD_REPLY','PEER');
        const offset=action==='open'&&response.meta.offset!==project.size?
          Math.floor(response.meta.offset/B.chunk)*B.chunk:response.meta.offset;
        return {status:'TRANSFER',meta:{offset,sealed:action==='seal'&&offset===project.size,sha256:project.sha256}};
      },active);
    },
    run(binding,input){
      const {entrypoint,language,resourceProfile,arguments:args,artifacts,timeoutSeconds,project}=input.request;
      const task={entrypoint,language,resourceProfile,arguments:args,artifacts,timeoutSeconds,project};
      if(streaming){
        const id=input.snapshot.uploadId,fields=find(id);
        need(binding.jobId===id&&projects.row(id).phase==='GUEST_SEALED','PACKAGE_RUN_BINDING');
        return send('package-run',binding.attemptId,{packageId:fields.packageId,taskId:id,bindingDigest:fields.bindingDigest,input:task});
      }
      return send('run',binding.attemptId,{transferId:input.snapshot.uploadId,input:task});
    },
    result(binding,timeout){return send('result',binding.attemptId,null,timeout);},
    cancel(binding){return send('cancel',binding.attemptId);},
    finalize(binding,timeout){return send('finalize',binding.attemptId,null,timeout);},
    queryCleanup(binding,timeout){return send('queryCleanup',binding.attemptId,null,timeout);},
    async receive(binding,files,resultDigest,end=Infinity){
      if(streaming){
        if(files.every(f=>f.missing))return;
        const {attemptId,jobId}=binding;
        const active=()=>{remaining(end);return streaming.active();};
        const original=find(jobId);
        const packageId=resultPackageId(attemptId,resultDigest);
        const query={packageId,bindingDigest:resultDigest};
        const reply=await send('package-result',attemptId,query,remaining(end));
        need(reply.status==='PRESENT'&&reply.meta?.packageId===packageId&&reply.meta.attemptId===attemptId&&
          reply.meta.bindingDigest===resultDigest&&active(),'PACKAGE_RESULT_OFFER');
        const {size,sha256}=reply.meta;
        const fields={...original,...query,attemptId,direction:'result',size,sha256};
        await transfer(fields,attemptId,active,null,(file,ticket)=>
          resultPackage(file,ticket,{files},attemptId,(entry,parts)=>
            projects.storePackageArtifact(binding,entry,parts,active),resultDigest),null,null,undefined,false,end);
        return;
      }
      const manifest=new Map(files.map(file=>[file.path,file]));
      await projects.receive(binding,files,async ({name,offset})=>{
        const file=manifest.get(name);
        const parts=[];
        for(let at=offset;at<Math.min(file.size,offset+B.chunk);at+=chunk){
          const x=await send('artifact',binding.attemptId,{path:name,offset:at},remaining(end));
          need(x.status==='PRESENT'&&x.meta?.offset===at&&typeof x.meta.data==='string','WINDOWS_ARTIFACT_REPLY','PEER');
          const bytes=Buffer.from(x.meta.data,'base64');
          need(bytes.toString('base64')===x.meta.data&&bytes.length===Math.min(chunk,file.size-at),'WINDOWS_ARTIFACT_REPLY','PEER');
          parts.push(bytes);
        }
        return {status:'TRANSFER',meta:{sha256:file.sha256,block:block(offset,Buffer.concat(parts))}};
      });
    },
    activeTransfers(){return inFlight.size;},
    abort(task){
      for(const [packageId,route] of inFlight)if(!task||route.task===task){
        streaming.host().cancel(route.transferId);
        void send('package-cancel',route.attempt,{packageId}).catch(()=>{});
      }
    }
  };
}
