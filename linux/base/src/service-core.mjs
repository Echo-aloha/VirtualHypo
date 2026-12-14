import { packLocal } from './e-profile.mjs';
import { randomUUID } from 'node:crypto';
import { checkRole, uuid } from './service-config.mjs';
import { createRequire } from 'node:module';
import { decode, validate, reply, failure, frameLimit } from './local-protocol.mjs';

export function openController(scope, role, runtime = null, service = null) {
  checkRole(role);
  const test = uuid.test(scope);
  if (!test && !['development','a2','production'].includes(scope)) throw new Error('INVALID_SCOPE');
  if (runtime && (!test || scope !== runtime.scope || role !== runtime.platform)) throw failure('TEST_SCOPE_REQUIRED');
  if (service && (scope!=='a2' || runtime)) throw failure('INVALID_SERVICE_SCOPE');
  const store = test && !runtime ? createRequire(import.meta.url)('./fixture-store.mjs').openFixture(scope,role) : null;
  const instanceId = service?.instanceId ?? runtime?.instanceId ?? randomUUID();

  function handle(bytes, sid) {
    let requestId=null, op=null;
    try {
      if (typeof sid !== 'string' || !/^S-1-\d+(?:-\d+)+$/.test(sid) || (!test && sid === 'S-1-0-0')) {
        throw failure('ACCESS_DENIED');
      }
      if (bytes.length > frameLimit) throw failure('FRAME_LIMIT');
      let request;
      try { request=decode(bytes); } catch { throw failure('INVALID_MESSAGE'); }
      if (typeof request?.requestId === 'string' && uuid.test(request.requestId)) requestId=request.requestId;
      if (typeof request?.op === 'string' && request.op.length<=40) op=request.op;
      if (runtime && sid !== 'S-1-0-0') throw failure('ACCESS_DENIED');
      const windows=service?.scope==='windows-dev';
      const legacyWindows=windows && request.payload?.scope==='linux-dev';
      if (windows) {
        if (role!=='windows' || sid!==service.clientSid) throw failure('ACCESS_DENIED');
        if (op!=='nodeStatus') {
          if (!service.handle) throw failure('WINDOWS_ADMISSION_CLOSED');
          if (!['project','getResult','cancel'].includes(op)) throw failure('OP_NOT_ALLOWED');
          validate(request,role,false,'windows-dev');
          const value=service.handle(op,request.payload,request);
          const data={platform:role,instanceId,identity:'OS_PIPE',environment:'windows-dev',dispatchable:false,data:packLocal(value)};
          if(data.data.length>48000)throw failure('FRAME_LIMIT');
          return reply(requestId,op,{ok:true,data});
        }
        validate(request,role,false,legacyWindows?'linux-dev':false);
        const observation=service.status();
        const data={platform:role,instanceId,identity:'OS_PIPE',dispatchable:false,
          authorizationScope:'windows-dev',taskAuthorization:'NONE'};
        if (legacyWindows) {
          const {taskGrant, ...visible} = observation;
          return reply(requestId,op,{ok:true,data:{...data,environment:'linux-dev',
            data:packLocal({...data,...visible,acceptsDevelopmentJobs:false,taskAuthorization:'NONE',
              scope:'windows-dev',environment:'windows-dev',idleExiting:false})}});
        }
        return reply(requestId,op,{ok:true,data:{...data,...observation,scope:'windows-dev',environment:'windows-dev'}});
      }
      const live=['e1','linux-dev'].includes(service?.scope)?service.scope:false;
      validate(request,role,!!runtime,live);
      if(live){
        if(sid==='S-1-0-0'||sid!==service.clientSid)throw failure('ACCESS_DENIED');
        const value=service.handle(op,request.payload,sid);
        const data={platform:role,instanceId,identity:'OS_PIPE',environment:live,dispatchable:false,data:packLocal(value)};
        if(data.data.length>48000)throw failure('FRAME_LIMIT');
        return reply(requestId,op,{ok:true,data});
      }
      let data;
      if (op === 'nodeStatus') {
        data={platform:role,instanceId,environment:test?'test':scope,dispatchable:false,
          state:test?'TEST_FIXTURE':'UNPROVISIONED', identity:sid==='S-1-0-0'?'SYNTHETIC':'OS_PIPE'};
        if (runtime) Object.assign(data,runtime.status());
        if (service) Object.assign(data,service.status());
      } else if (runtime && ['submit','getResult','cancel'].includes(op)) {
        data={...runtime.handle(op,request.payload),identity:'SYNTHETIC',dispatchable:false};
      } else if (store && ['testRecord','testRead'].includes(op)) {
        data=store.probe(request.payload.id,sid,op==='testRecord');
      } else {
        throw failure(op.startsWith('test')?'OP_NOT_ALLOWED':'NOT_IMPLEMENTED');
      }
      return reply(requestId,op,{ok:true,data});
    } catch(e) {
      const code=/^[A-Z_]+$/.test(e.code??e.message)?(e.code??e.message):'INTERNAL';
      return reply(requestId,op,{ok:false,error:{code,message:code,dispatchable:false}});
    }
  }
  return {handle,close:()=>{ store?.close(); return service?.close(); }};
}
