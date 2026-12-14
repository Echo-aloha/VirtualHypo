// Offline linux-node job entry. Nested tasks exercise the frozen Agent as the outer task user.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';
import { NodeStore } from '../src/store.mjs';
import { Guest } from '../src/guest.mjs';
import { executeNext } from '../src/controller.mjs';
import { exchangeFrame } from '../src/transport.mjs';
import { capture, spec } from '../src/request.mjs';

const src = process.cwd();
if (process.platform !== 'linux' || process.getuid() !== 65534 ||
    !/^\/var\/lib\/virtualhypo\/work\/[0-9a-f-]{36}\/src$/.test(src)) {
  throw new Error('ISOLATED_VH_LINUX_JOB_REQUIRED');
}
const fixture = fileURLToPath(new URL('./linux-peer.py', import.meta.url));
const source = fileURLToPath(new URL('./workload', import.meta.url));
const root = await fs.mkdtemp(path.join(path.dirname(src), 'tmp', 'vh3-'));
const vmId = randomUUID();
const peer = spawn('/usr/bin/python3', ['-B', fixture, root, vmId], {stdio: ['pipe','pipe','inherit']});
const exited = once(peer, 'exit');
const lines = createInterface({input: peer.stdout});
const address = path.relative(src, path.join(root, 'agent.sock'));
const exchange = (frame, seconds) => exchangeFrame(() => createConnection(address), frame, seconds);

let store;
try {
  const ready = await Promise.race([once(lines, 'line', {signal: AbortSignal.timeout(10000)}), exited]);
  assert.equal(ready[0], 'READY');
  const guest = new Guest({platform: 'linux', vmId, configGeneration: 1}, exchange);
  for (const [arg, expected, timeout, cancel] of [
    ['0','completed',15,false], ['7','failed',15,false],
    ['wait','timed_out',1,false], ['wait','cancelled',20,true]
  ]) {
    const request = {platform: 'linux', source, entrypoint: 'entry.py', arguments: [arg],
      artifacts: ['proof.txt'], timeoutSeconds: timeout, idempotencyKey: randomUUID()};
    // The synthetic peer owns a private queue, never the public service endpoint.
    store ??= new NodeStore('linux', path.join(root, 'smoke.sqlite'));
    const files = await capture(source, request.entrypoint);
    const {id} = store.submit(spec(request), files);
    assert.equal(store.submit(spec(request), files).id, id);
    const running = executeNext(store, guest);
    if (cancel) {
      // Wait for evidence of the actual child, so this covers in-flight cancellation.
      const proof = path.join(root, 'work', id, 'src', 'proof.txt');
      const deadline = Date.now() + 15000;
      while (!(await fs.stat(proof).catch(() => null)) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      store.cancel(id);
    }
    await running;
    const result = store.result(id, true);
    console.log(JSON.stringify({id, status: result.status, exitCode: result.exitCode,
      phase: result.phase, cleanupSucceeded: result.cleanupSucceeded, diagnostic: result.diagnostic}));
    assert.equal(result.status, expected);
    assert.equal(result.phase, 'DONE');
    assert.equal(result.cleanupSucceeded, true);
    if (arg !== 'wait') assert.equal(result.exitCode, Number(arg));
    else assert.notEqual(result.exitCode, 0);
    assert.match(result.stdout, /task stdout/);
    assert.match(result.stderr, /task stderr/);
    assert.deepEqual(result.missingArtifacts, []);
    assert.equal(Buffer.from(result.artifacts[0].content, 'base64').toString(), 'guest proof\n');
    assert.equal(await fs.stat(path.join(root, 'work', id)).catch(e => e.code), 'ENOENT');
  }
} finally {
  store?.db.close();
  peer.stdin.end();
  const [code] = await exited;
  assert.equal(code, 0);
}
