import net from 'node:net';
import {createHmac, randomUUID, timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import { B, block, unframe } from './project-model.mjs';
import { requireThat as need, shape } from './task-model.mjs';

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

export function windowsTaskLink(key, session, projects) {
  function send(op, attempt, value=null, timeout) {
    const payload=value===null?'':Buffer.from(JSON.stringify(value)).toString('base64');
    return exchange(key,{op,attempt,payload,generation:session.generation,agentInstance:session.agentInstance},timeout);
  }
  return {
    identity(){return send('identity',emptyAttempt);},
    async upload(jobId,input,active){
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
      return send('run',binding.attemptId,{transferId:input.snapshot.uploadId,
        input:{entrypoint,language,resourceProfile,arguments:args,artifacts,timeoutSeconds,project}});
    },
    result(binding,timeout){return send('result',binding.attemptId,null,timeout);},
    cancel(binding){return send('cancel',binding.attemptId);},
    finalize(binding,timeout){return send('finalize',binding.attemptId,null,timeout);},
    queryCleanup(binding,timeout){return send('queryCleanup',binding.attemptId,null,timeout);},
    async receive(binding,files){
      const manifest=new Map(files.map(file=>[file.path,file]));
      await projects.receive(binding,files,async ({name,offset})=>{
        const file=manifest.get(name);
        const parts=[];
        for(let at=offset;at<Math.min(file.size,offset+B.chunk);at+=chunk){
          const x=await send('artifact',binding.attemptId,{path:name,offset:at});
          need(x.status==='PRESENT'&&x.meta?.offset===at&&typeof x.meta.data==='string','WINDOWS_ARTIFACT_REPLY','PEER');
          const bytes=Buffer.from(x.meta.data,'base64');
          need(bytes.toString('base64')===x.meta.data&&bytes.length===Math.min(chunk,file.size-at),'WINDOWS_ARTIFACT_REPLY','PEER');
          parts.push(bytes);
        }
        return {status:'TRANSFER',meta:{sha256:file.sha256,block:block(offset,Buffer.concat(parts))}};
      });
    }
  };
}
