import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const tools = new Map([
  ['cl', 'cl.exe'],
  ['dotnet', 'dotnet.exe'],
  ['node', process.execPath],
  ['python', 'python.exe']
]);
const workspace = realpathSync(import.meta.dirname);
const manifest = path.join(workspace, 'workflow.json');
const receipt = path.join(workspace, 'workflow-result.json');

function validate(condition, message) {
  if (!condition) throw new Error(message);
}

function readPlan() {
  const info = statSync(manifest);
  validate(info.isFile() && info.size > 0 && info.size <= 16384, 'Invalid workflow manifest size');
  const plan = JSON.parse(readFileSync(manifest, 'utf8'));
  validate(plan && Number.isInteger(plan.timeoutSeconds) && plan.timeoutSeconds > 0 && plan.timeoutSeconds <= 300 &&
    Array.isArray(plan.steps) && plan.steps.length >= 2 && plan.steps.length <= 12, 'Invalid workflow limits');
  const names = new Set();
  for (const step of plan.steps) {
    validate(step && typeof step.name === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(step.name) &&
      !names.has(step.name), 'Invalid or repeated workflow step name');
    names.add(step.name);
    validate(tools.has(step.tool) || step.tool === 'workspace', `Unsupported tool in ${step.name}`);
    validate(Array.isArray(step.args) && step.args.length <= 16 &&
      step.args.every(arg => typeof arg === 'string' && !arg.includes('\0') && Buffer.byteLength(arg) <= 512),
      `Invalid arguments in ${step.name}`);
    if (step.tool === 'workspace') {
      validate(typeof step.executable === 'string' &&
        /^(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.exe$/i.test(step.executable), `Invalid executable in ${step.name}`);
    } else {
      validate(step.executable === undefined, `Unexpected executable in ${step.name}`);
    }
    validate(step.stdoutEquals === undefined || typeof step.stdoutEquals === 'string' &&
      Buffer.byteLength(step.stdoutEquals) <= 256, `Invalid expected output in ${step.name}`);
  }
  return plan;
}

function executable(step) {
  if (step.tool !== 'workspace') return tools.get(step.tool);
  const actual = realpathSync(path.join(workspace, step.executable));
  const relative = path.relative(workspace, actual);
  validate(relative && relative !== '..' && !relative.startsWith('..' + path.sep) &&
    !path.isAbsolute(relative) && statSync(actual).isFile(), `Executable leaves the workspace in ${step.name}`);
  return actual;
}

function runStep(step, remaining) {
  const start = performance.now();
  let result;
  try {
    result = spawnSync(executable(step), step.args, {
      cwd: workspace, shell: false, windowsHide: true, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'], timeout: remaining, maxBuffer: 128 * 1024
    });
  } catch (error) {
    return {name:step.name, state:'FAILED', exitCode:1, elapsedMs:Math.round(performance.now()-start),
      error:error.code ?? error.message};
  }
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  const timedOut = result.error?.code === 'ETIMEDOUT';
  const outputMismatch = step.stdoutEquals !== undefined && result.stdout?.trim() !== step.stdoutEquals;
  const exitCode = timedOut ? 124 : result.status || (result.error || result.signal || outputMismatch ? 1 : 0);
  return {name:step.name, state:timedOut?'TIMED_OUT':exitCode?'FAILED':'PASSED', exitCode,
    elapsedMs:Math.round(performance.now()-start),
    ...(outputMismatch && !result.error ? {error:'OUTPUT_MISMATCH'} : {}),
    ...(result.error ? {error:result.error.code} : {})};
}

const plan = readPlan();
validate(!existsSync(receipt), 'A workflow receipt already exists');
const start = performance.now();
const results = [];
for (const step of plan.steps) {
  const remaining = Math.floor(plan.timeoutSeconds * 1000 - (performance.now() - start));
  const result = remaining > 0 ? runStep(step, remaining) :
    {name:step.name, state:'TIMED_OUT', exitCode:124, elapsedMs:0};
  results.push(result);
  if (result.exitCode !== 0) break;
}
const exitCode = results.at(-1).exitCode;
writeFileSync(receipt, JSON.stringify({
  state:results.at(-1).state, elapsedMs:Math.round(performance.now()-start),
  steps:results, notRun:plan.steps.slice(results.length).map(step => step.name)
}, null, 2) + '\n', {flag:'wx'});
process.exitCode = exitCode;
