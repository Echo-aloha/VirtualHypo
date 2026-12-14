// Real MCP stdio frames. Only the two test controllers use synthetic identities.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fixturePaths, roles } from '../src/service-config.mjs';

assert.equal(process.platform, 'win32');
const scope = randomUUID();
const root = path.dirname(fixturePaths(scope, 'linux').root);
assert(!fs.existsSync(root));
const env = {...process.env, VH3_SCOPE: scope, VH3_TEST_TRANSPORT: 'fixture'};
delete env.NODE_OPTIONS;
delete env.NODE_PATH;
for (const role of roles) env['VH3_FIXTURE_' + role.toUpperCase()] = randomBytes(32).toString('hex');
const processes = new Set();
const controllers = new Map();

async function bounded(operation, what, ms = 8000) {
  return Promise.race([operation, delay(ms, null, {ref: false}).then(() => {
    throw new Error(what + ' exceeded deadline');
  })]);
}

function launch(args) {
  const child = spawn(process.execPath, args, {env, windowsHide: true});
  processes.add(child);
  child.stderr.pipe(process.stderr, {end: false});
  child.stdin.on('error', () => {});
  child.closed = once(child, 'close');
  return child;
}

async function stop(child) {
  child.stdin.end();
  let result;
  try {
    result = await bounded(child.closed, 'shutdown');
  } catch (error) {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await bounded(child.closed, 'forced shutdown');
    throw error;
  } finally {
    processes.delete(child);
  }
  assert.deepEqual(result, [0, null]);
}

function cli() {
  const p = spawnSync(process.execPath, ['cli.mjs', 'nodes'], {env, windowsHide: true, encoding: 'utf8', timeout: 7500});
  assert.equal(p.status, 0, p.stderr);
  return JSON.parse(p.stdout);
}

try {
  for (const role of roles) {
    const init = spawnSync(process.execPath, ['src/node-entry.mjs', 'init-test', scope, role],
      {env, windowsHide: true, encoding: 'utf8', timeout: 5000});
    assert.equal(init.status, 0, init.stderr);
    const host = launch(['test/fixture-service.mjs', role]);
    controllers.set(role, host);
    const [line] = await bounded(once(host.stdout, 'data'), 'controller start');
    assert.equal(line.toString().trim(), 'READY');
  }

  const baseline = cli();
  assert.deepEqual(baseline.map(n => n.platform), roles);
  for (const node of baseline) {
    assert.equal(node.identity, 'SYNTHETIC');
    assert.equal(node.dispatchable, false);
    assert.equal(node.environment, 'test');
  }
  const server = launch(['mcp.mjs']);
  const lines = createInterface({input: server.stdout, crlfDelay: Infinity})[Symbol.asyncIterator]();
  let id = 0;
  async function request(method, params) {
    const frame = {jsonrpc: '2.0', id: ++id, method, params};
    server.stdin.write(JSON.stringify(frame) + '\n');
    const {done, value} = await bounded(lines.next(), method);
    assert.equal(done, false, method + ' closed stdio');
    const response = JSON.parse(value);
    assert.equal(response.jsonrpc, '2.0');
    assert.equal(response.id, id);
    assert.equal(response.error, undefined, JSON.stringify(response.error));
    return response.result;
  }
  const init = await request('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'vh3-stdio-contract', version: '1.0.0'}
  });
  assert.equal(init.protocolVersion, '2025-11-25');
  assert.equal(init.serverInfo.name, 'virtualhypo-v3-candidate');
  assert(init.capabilities.tools);
  server.stdin.write(JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'}) + '\n');
  const {tools} = await request('tools/list', {});
  const expected = {
    review_environment_status: [], submit_review: ['entrypoint', 'platform', 'source'],
    get_review_result: ['id', 'platform'], cancel_review: ['id', 'platform']
  };
  assert.deepEqual(tools.map(t => t.name).sort(), Object.keys(expected).sort());
  for (const {name, inputSchema: schema} of tools) {
    assert.equal(schema.type, 'object');
    assert.deepEqual([...(schema.required ?? [])].sort(), expected[name]);
    if (name === 'review_environment_status') assert.deepEqual(Object.keys(schema.properties), []);
    else assert.deepEqual(schema.properties.platform.enum, roles);
    if (name === 'submit_review') {
      assert.equal(schema.properties.artifacts.maxItems, 16);
      assert.equal(schema.properties.timeoutSeconds.maximum, 900);
      assert.equal(schema.properties.timeoutSeconds.minimum, 1);
    }
    if (schema.properties.id) assert.equal(schema.properties.id.format, 'uuid');
  }
  console.log('initialize', init.protocolVersion, 'initialized sent, tools/list + schemas', tools.length);

  async function invoke(name, args = {}, expectError = false) {
    const result = await request('tools/call', {name, arguments: args});
    assert.equal(result.isError ?? false, expectError);
    assert.equal(result.content.length, 1);
    assert.equal(result.content[0].type, 'text');
    const body = JSON.parse(result.content[0].text);
    for (const item of Array.isArray(body) ? body : [body]) assert.equal(item.dispatchable, false, name);
    return body;
  }
  const both = await invoke('review_environment_status');
  assert.deepEqual(both, baseline);
  for (const name of ['submit_review', 'get_review_result', 'cancel_review']) {
    const args = name === 'submit_review'
      ? {platform: 'windows', source: path.join(root, 'no-source'), entrypoint: 'synthetic.py'}
      : {platform: 'windows', id: randomUUID()};
    assert.equal((await invoke(name, args, true)).code, 'NOT_IMPLEMENTED');
  }
  await stop(controllers.get('linux'));
  const partial = await invoke('review_environment_status');
  assert.equal(partial[0].error.code, 'SERVICE_UNAVAILABLE');
  assert.deepEqual(partial[1], baseline[1]);
  assert.equal((await invoke('submit_review', {
    platform: 'linux', source: path.join(root, 'no-source'), entrypoint: 'synthetic.py'
  }, true)).code, 'SERVICE_UNAVAILABLE');
  await stop(server);
  assert.equal((await bounded(lines.next(), 'stdout EOF')).done, true);
  assert.deepEqual(cli(), partial);
  console.log('tools/call both + partial, submit/result/cancel closed, clean stdout frames', id);
  console.log('MCP_PROTOCOL_TESTED_WITH_FIXTURE: original Windows controller alive after MCP exit');
} finally {
  const cleanup = await Promise.allSettled([...processes].map(stop));
  for (const outcome of cleanup) if (outcome.status === 'rejected') throw outcome.reason;
  if (path.basename(root) === scope && path.basename(path.dirname(root)) === 'VirtualHypoV3-A1') {
    fs.rmSync(root, {recursive: true, force: true});
  }
}
