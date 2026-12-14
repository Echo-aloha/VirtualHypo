import net from 'node:net';
import { once } from 'node:events';
import { writeSync } from 'node:fs';
import { FixtureAuthority } from '../src/fixture-authority.mjs';
import { openController } from '../src/service-core.mjs';
import { Scheduler } from '../src/scheduler.mjs';
import { connect, request, file, alice } from './b1-fixture.mjs';
import { endpoint, serveFixture } from './fixture-pipe.mjs';
import { checked, transport } from './b2-fixture.mjs';

const [raw, cut] = process.argv.slice(2);
const config = checked(JSON.parse(raw));
const {scope,deployment:{platform}} = config;
if (process.env.VH3_TEST_TRANSPORT !== 'b2' || scope !== process.env.VH3_SCOPE) throw Error('TEST_ONLY');
function interrupt(point) {
  if (cut !== point) return;
  writeSync(1, 'BREAK ' + point + '\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20000);
  process.exit(70);
}
let authority, store, scheduler, server, stopping = false;
const sockets = new Set();
function fatal(e) {
  console.error('STOP',e.code ?? e.message);
  process.exit(2); // OS releases the gate. No implicit reacquisition or task retry.
}
async function stop() {
  if (stopping) return;
  stopping = true;
  server?.close();
  for (const s of sockets) s.destroy();
  await scheduler?.stop();
  store?.close();
  authority?.close();
}
try {
  authority = new FixtureAuthority(config, interrupt);
  store = connect({...config,owner:authority.owner,checkpoint:authority.checkpoint,journal:authority});
  scheduler = new Scheduler(store, transport(config,authority), interrupt);
  await scheduler.start(fatal);
  const runtime = {
    scope,platform,instanceId:authority.owner.controllerInstanceId,
    status() {
      const {active,node,queued,slot} = store.inspect();
      return {state:'B2_ISOLATED',testEligibility:node.eligibility,occupied:!!slot,
        phase:active?.phase ?? null,queue:queued.length,epoch:node.controllerEpoch,
        recovery:scheduler.recovery.report.reason,tries:scheduler.recovery.report.attempts};
    },
    handle(op,p) {
      try {
        if (op === 'submit') {
          const input = {...request(platform,p.idempotencyKey),timeoutSeconds:p.timeoutSeconds};
          const jobId = store.submit(alice,input,[file()]);
          scheduler.wake();
          return {jobId,platform};
        }
        if (op === 'cancel') store.cancel(alice,p.id);
        const {job,result,receipt} = store.get(alice,p.id);
        const {jobId,phase,execution,exitCode,artifacts,cleanup,verdict,cancel,attemptId,cleanupOpId} = job;
        return {jobId,platform,phase,execution,exitCode,artifacts,cleanup,verdict,cancel,attemptId,
          cleanupOpId,receiptId:receipt?.receiptId,cleanupSucceeded:receipt?.success ?? null,
          stdout:result?.stdout.text,artifactDigest:result?.files[0]?.sha256};
      } catch (e) {
        if (e.category === 'STORAGE') fatal(e);
        throw e;
      }
    }
  };
  const core = openController(scope,platform,runtime);
  server = net.createServer(socket => {
    sockets.add(socket);
    socket.once('close',()=>sockets.delete(socket));
    void serveFixture(socket,platform,core);
  });
  server.maxConnections=8;
  server.listen(endpoint(scope,platform)+'.b2');
  await once(server,'listening');
  console.log('READY');
  process.stdin.once('end',()=>stop().catch(fatal));
  process.stdin.resume();
} catch (e) { fatal(e); }
