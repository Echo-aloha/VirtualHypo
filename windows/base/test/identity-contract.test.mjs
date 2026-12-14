// In-memory A1 control messages only. This does not exercise Windows tokens.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openController } from '../src/service-core.mjs';
import { readReply, validate, version } from '../src/local-protocol.mjs';
import { packLocal, unpackLocal } from '../src/e-profile.mjs';
import { Scheduler } from '../src/scheduler.mjs';

// Older results and fresh controllers can have no in-memory measurements.
const scheduler = new Scheduler(null, null);
assert.deepEqual(unpackLocal(packLocal({timingMs:scheduler.timingFor(randomUUID())})), {timingMs:null});

const role = 'linux';
const id = randomUUID();
const op = 'nodeStatus';
const body = {version, requestId: id, op, platform: role, payload: {}, deadlineUtc: Date.now()+5000};
const request = Buffer.from(JSON.stringify(body));
for (const scope of ['development', 'a2', 'production']) {
  const controller = openController(scope, role);
  try {
    for (const invalid of ['S-1-0-0', '', 'S-1---', undefined]) {
      const result = controller.handle(request, invalid);
      assert.equal(result.error.code, 'ACCESS_DENIED');
      assert.equal(result.error.dispatchable, false);
    }
    const supplied = Buffer.from(JSON.stringify({...body, submitterSid:'S-1-0-0'}));
    assert.equal(controller.handle(supplied, 'S-1-5-123').error.code, 'INVALID_FIELDS');
  } finally {
    controller.close();
  }
}

const read = message => readReply(JSON.stringify(message), id, op, role, 'SYNTHETIC');
const data = {platform: role, identity:'SYNTHETIC', instanceId:randomUUID(), dispatchable:false};
const message = {version, requestId:id, op, ok:true, data};
assert.deepEqual(read(message), data);
const windowsStatus={...data,platform:'windows',identity:'OS_PIPE',
  project:{version:2},taskGrant:{id:randomUUID(),sha256:'0'.repeat(64)}};
assert.deepEqual(readReply(JSON.stringify({...message,data:windowsStatus}),id,op,'windows','OS_PIPE'),windowsStatus);
assert.throws(() => readReply(JSON.stringify({...message,data:{...windowsStatus,project:{deep:{flag:true}}}}),
  id,op,'windows','OS_PIPE'), {code:'INVALID_RESPONSE'});
const windowsProject={...body,platform:'windows',op:'project',deadlineUtc:Date.now()+4000,
  payload:{scope:'windows-dev',data:'e30=',grantId:randomUUID(),grantDigest:'1'.repeat(64),
    generation:2,sessionId:'2'.repeat(32),bootId:randomUUID()}};
assert.doesNotThrow(()=>validate(windowsProject,'windows',false,'windows-dev'));
assert.throws(()=>validate({...windowsProject,payload:{...windowsProject.payload,generation:0}},'windows',false,'windows-dev'),
  {code:'INVALID_FIELDS'});
for (const changes of [{requestId:randomUUID()}, {op:'submit'}, {version:'2.0'},
  {data:{...data, platform:'windows'}}, {data:{...data, identity:'OS_PIPE'}}, {data:{...data, instanceId:null}}]) {
  assert.throws(() => read({...message, ...changes}), {code:'PROTOCOL_MISMATCH'});
}
assert.throws(() => read({...message, data:{...data, dispatchable:true}}), {code:'INVALID_RESPONSE'});
for (const code of ['ACCESS_DENIED', 'BUSY', 'DEADLINE', 'FRAME_LIMIT', 'EXTRA_DATA']) {
  const refused = {version, requestId:null, op:null, ok:false, error:{code,dispatchable:false}};
  assert.throws(() => read(refused), {code});
  assert.throws(() => read({...refused, ok:true, data}), {code:'PROTOCOL_MISMATCH'});
}
console.log('Identity scope, response binding, closed dispatch and connection refusal contracts passed');
