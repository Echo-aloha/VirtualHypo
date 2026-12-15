import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { captureProject, waitForWindowsImport } from '../src/project-client.mjs';

test('Windows slow import polls only the same upload until sealed within its ticket', async t => {
  let now=0, polls=0;
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'setTimeout',(done,ms)=>{now+=ms;done();});
  await waitForWindowsImport(async q=>{
    assert.deepEqual(q,{action:'status',uploadId:'u'});
    polls++;
    return {uploadId:'u',requestDigest:'d',phase:now>=7500?'SEALED':'OPEN'};
  },'u','d',55000);
  assert.ok(polls>12 && now>=7500);
  await assert.rejects(waitForWindowsImport(async()=>({uploadId:'u',requestDigest:'d',phase:'OPEN'}),
    'u','d',now+250),{code:'PACKAGE_NOT_SEALED'});
  for(const bad of [{uploadId:'v',requestDigest:'d'},{uploadId:'u',requestDigest:'x'}]){
    await assert.rejects(waitForWindowsImport(async()=>({...bad,phase:'SEALED'}),'u','d',now+1000),{code:'JOB_BINDING'});
  }
  await assert.rejects(waitForWindowsImport(async()=>{throw Object.assign(new Error(),{code:'WINDOWS_SESSION_STALE'});},
    'u','d',now+1000),{code:'WINDOWS_SESSION_STALE'});
});

test('Windows project attribute checker inherits normal environment but no domain token', {
  skip: process.platform !== 'win32',
}, async t => {
  const tokenName = 'vH3_WindowS_Domain_TokeN';
  assert.equal(Object.keys(process.env).some(name => name.toUpperCase() === tokenName.toUpperCase()), false);
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'vh3-project-attributes-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prior=process.env.VH3_WORKSPACE_ROOT;
  process.env.VH3_WORKSPACE_ROOT=path.dirname(root);
  t.after(()=>{if(prior===undefined)delete process.env.VH3_WORKSPACE_ROOT;else process.env.VH3_WORKSPACE_ROOT=prior;});
  process.env[tokenName] = 'non-secret-test-placeholder';
  process.env.VH3_ATTRIBUTE_TEST_MARKER = 'expected';
  let calls = 0;
  const execFile = childProcess.execFile;
  const mock = t.mock.method(childProcess, 'execFile', (file, args, options, done) => {
    calls++;
    assert.equal(Object.keys(options.env).some(name => name.toUpperCase() === tokenName.toUpperCase()), false);
    assert.equal(options.env.VH3_ATTRIBUTE_TEST_MARKER, 'expected');
    const guard = "if ([Environment]::GetEnvironmentVariable('VH3_WINDOWS_DOMAIN_TOKEN') -or $env:VH3_ATTRIBUTE_TEST_MARKER -ne 'expected') { exit 9 };";
    return execFile(file, [...args.slice(0, -1), guard + args.at(-1)], options, done);
  });
  syncBuiltinESMExports();
  try {
    await writeFile(path.join(root, 'main.cmd'), '@echo off\r\n');
    await captureProject({
      platform: 'windows', project: true, source: root, entrypoint: 'main.cmd',
      language: 'cmd', resourceProfile: 'dev', idempotencyKey: 'attribute-env-test',
    });
    assert.ok(calls > 0);
    assert.equal(process.env[tokenName] === 'non-secret-test-placeholder', true);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
    delete process.env[tokenName];
    delete process.env.VH3_ATTRIBUTE_TEST_MARKER;
  }
});
