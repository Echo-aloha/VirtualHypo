import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {basename,join} from 'node:path';
import {examples} from './tools-examples.mjs';
import {checkResult} from '../src/task-model.mjs';
import {result} from './b1-fixture.mjs';
assert.equal(basename(process.cwd()),'B1-verify');
test('compile failure is terminal and cannot carry a run',()=>{
  const fail={state:'FAILED',exitCode:1,elapsedMs:17}, none={state:'NOT_RUN',exitCode:null,elapsedMs:0};
  const x=result({}, {execution:'FAILED',exitCode:1,files:[],stages:{compile:fail,run:none}});
  checkResult(x,[],true);
  assert.throws(()=>checkResult({...x,stages:{compile:fail,run:fail}},[],true));
  assert.throws(()=>checkResult({...x,stages:{compile:none,run:none}},[],true));
});
test('seven distinct immutable inputs (no language invocation)',async()=>{
  const p=await examples(mkdtempSync(join(process.cwd(),'tools-')));
  assert.equal(p.plan.length,7);
  assert.equal(p.plan[0].descriptor.count,512);
  assert.equal(new Set(p.plan.map(x=>x.requestDigest)).size,7);
  writeFileSync('tools-plan.json',JSON.stringify(p),{flag:'wx'});
});
