import { uuid } from './service-config.mjs';

export const version = '3.0';
export const frameLimit = 65536;
export function failure(code) { return Object.assign(new Error(code), {code}); }
export function reply(requestId, op, fields) { return {version,requestId,op,...fields}; }
// JSON.parse accepts repeated keys. Check the original tokens before dispatch.
export function decode(bytes, maxDepth = 2) {
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  const request=JSON.parse(text);
  const stack=[];
  for (const [token,colon] of text.matchAll(/"(?:\\.|[^"\\])*"(\s*:)?|[{}\[\]]/g)) {
    if (token==='[' || (token==='{' && stack.length>=maxDepth)) throw failure('INVALID_MESSAGE');
    if (token==='{') stack.push(new Set());
    if (token==='}') stack.pop();
    if (colon) {
      const name=JSON.parse(token.slice(0,-colon.length));
      const keys=stack.at(-1);
      if (keys.has(name)) throw failure('INVALID_MESSAGE');
      keys.add(name);
    }
  }
  return request;
}
// Pre-dispatch native refusals have no trusted request identifier. Only accept
// bounded, known failures here. Successful replies always require full binding.
export function readReply(text, requestId, op, role, identity) {
  let response;
  try { response = decode(Buffer.from(text), role==='windows'&&op==='nodeStatus'?3:2); }
  catch { throw failure('INVALID_RESPONSE'); }
  if (response?.version !== version) throw failure('PROTOCOL_MISMATCH');
  if (response.ok === false && response.requestId === null && response.op === null &&
      ['ACCESS_DENIED','DEADLINE','BUSY','FRAME_LIMIT','EXTRA_DATA'].includes(response.error?.code)) {
    throw failure(response.error.code);
  }
  if (response.requestId !== requestId || response.op !== op) throw failure('PROTOCOL_MISMATCH');
  if (response.ok !== true) throw failure(response.error?.code ?? 'INVALID_RESPONSE');
  const data = response.data;
  if (data?.dispatchable !== false) throw failure('INVALID_RESPONSE');
  if (op === 'nodeStatus' && (data.platform !== role || data.identity !== identity ||
      typeof data.instanceId !== 'string' || !uuid.test(data.instanceId))) throw failure('PROTOCOL_MISMATCH');
  return data;
}

export function validate(request, role, isolatedTasks = false, live = false) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw failure('INVALID_MESSAGE');
  const {version:v,requestId,op,platform,deadlineUtc,payload} = request;
  if (Object.keys(request).length !== 6 || Object.keys(request).some(k =>
    !['version','requestId','op','platform','deadlineUtc','payload'].includes(k))) throw failure('INVALID_FIELDS');
  if (v !== version) throw failure('PROTOCOL_MISMATCH');
  if (!uuid.test(requestId) || typeof requestId !== 'string') throw failure('INVALID_REQUEST_ID');
  if (platform !== role) throw failure('WRONG_PLATFORM');
  if (!Number.isSafeInteger(deadlineUtc) || deadlineUtc <= Date.now() || deadlineUtc > Date.now()+5000) throw failure('DEADLINE');
  if (!payload || Array.isArray(payload) || typeof payload !== 'object') throw failure('INVALID_PAYLOAD');
  if(op==='project'&&live==='linux-dev'&&role==='linux'){
    if(Object.keys(payload).sort().join(',')!=='data,scope'||payload.scope!==live||typeof payload.data!=='string')throw failure('INVALID_FIELDS');
    return;
  }
  if(op==='project'&&live==='windows-dev'&&role==='windows'){
    const fields=Object.keys(payload).filter(key=>key!=='domainToken').sort().join(',');
    if(Object.hasOwn(payload,'domainToken') && (typeof payload.domainToken!=='string'||!/^[0-9a-f]{64}$/.test(payload.domainToken)))
      throw failure('INVALID_FIELDS');
    const grant=fields==='bootId,data,generation,grantDigest,grantId,scope,sessionId'&&uuid.test(payload.grantId)&&
      typeof payload.grantDigest==='string'&&/^[a-f0-9]{64}$/.test(payload.grantDigest)&&
      Number.isSafeInteger(payload.generation)&&payload.generation>0&&typeof payload.sessionId==='string'&&
      /^[a-f0-9]{32}$/.test(payload.sessionId)&&typeof payload.bootId==='string'&&uuid.test(payload.bootId);
    if(payload.scope!==live||typeof payload.data!=='string'||(fields!=='data,scope'&&!grant))
      throw failure('INVALID_FIELDS');
    return;
  }
  if (!['nodeStatus','submit','getResult','cancel','getArtifact','testRecord','testRead'].includes(op)) throw failure('OP_NOT_ALLOWED');
  if(live){
    const keys={nodeStatus:'scope',submit:'data,scope',getResult:'id,scope',cancel:'id,scope'};
    const token = live === 'windows-dev' && role === 'windows' && ['getResult','cancel'].includes(op) && Object.hasOwn(payload,'domainToken');
    if(token && (typeof payload.domainToken!=='string'||!/^[0-9a-f]{64}$/.test(payload.domainToken)))throw failure('INVALID_FIELDS');
    if(payload.scope!==(live===true?'e1':live)||Object.keys(payload).filter(key=>!token||key!=='domainToken').sort().join(',')!==keys[op]||
      (op==='submit' && typeof payload.data!=='string') ||
      (['getResult','cancel'].includes(op) && !uuid.test(payload.id)))throw failure('INVALID_FIELDS');
    return;
  }
  if (isolatedTasks && op === 'submit') {
    if (Object.keys(payload).sort().join(',') !== 'idempotencyKey,timeoutSeconds' ||
      typeof payload.idempotencyKey !== 'string' || !Number.isSafeInteger(payload.timeoutSeconds) ||
      payload.timeoutSeconds < 1 || payload.timeoutSeconds > 5) throw failure('INVALID_FIXTURE_TASK');
    return;
  }
  const test = op === 'testRecord' || op === 'testRead' || (isolatedTasks && ['getResult','cancel'].includes(op));
  if (test ? Object.keys(payload).length !== 1 || typeof payload.id !== 'string' || !uuid.test(payload.id) : Object.keys(payload).length !== 0) throw failure('INVALID_FIELDS');
}
