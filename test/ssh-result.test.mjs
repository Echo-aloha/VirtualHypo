import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { claim } from '../src/state.mjs'
import { run } from '../src/process.mjs'
import { fixture } from './fixture.mjs'

const diagnostic = 'Host key verification failed.'
const collision = `[Console]::Error.WriteLine('${diagnostic}')\nexit 255`

function checkUnknown(r, stdout) {
  assert.equal(r.exitCode, 255)
  assert.equal(r.stdout, stdout)
  assert.equal(r.stderr, diagnostic + '\r\n')
  assert.ok(Number.isFinite(r.durationMs) && r.durationMs >= 0)
  assert.equal(r.timedOut, false)
  assert.equal(r.truncated, false)
  assert.equal(r.remoteEnd, 'unknown')
}

test('an untrusted readiness probe stops before the user command', async t => {
  const { cfg, save, cli, home } = await fixture(t)
  cfg.vms.windows.host = 'untrusted.invalid'
  await save()
  const r = await run(process.execPath, [cli, 'exec', 'windows', "'NOT_REACHED'"])
  assert.equal(r.exitCode, 1)
  assert.equal(JSON.parse(r.stderr).code, 'SSH_KEY')
  assert.equal(await readFile(home + '/attempts', 'utf8'), 'probe')
  const s = JSON.parse(await readFile(home + '/state.json'))[cfg.vms.windows.vmId]
  assert.deepEqual(s.leases, [])
  assert.equal(s.paused, undefined)
})

test('CLI preserves the command, releases the lease and suspends idle shutdown', async t => {
  const { cfg, save, home, command, src } = await fixture(t)
  cfg.idleShutdownMinutes = 1
  await save()
  const release = await claim({ home }, 'timer')
  assert.ok(release)
  t.after(release)
  const status = async () => (await command('status', 'windows'))[0]
  await command('start', 'windows')
  const before = await status()
  assert.equal(before.managed, true)
  assert.equal(before.paused, undefined)
  assert.equal(before.activeTasks, 0)
  checkUnknown(await command('exec', 'windows', "'REMOTE_PROBE_OK'\n" + collision), 'REMOTE_PROBE_OK\r\n')
  const after = await status()
  assert.equal(after.activeTasks, 0)
  assert.equal(after.managed, false)
  assert.equal(after.paused, 'remote end unknown')
  const state = JSON.parse(await readFile(home + '/state.json'))
  const s = state[cfg.vms.windows.vmId]
  assert.deepEqual(s.leases, [])
  s.idle = 0
  const { reap } = await import(pathToFileURL(src + '/core.mjs'))
  assert.equal(await reap({ ...cfg, home }, state), 0)
  assert.doesNotMatch(await readFile(home + '/calls', 'utf8'), /"action":"stop"/)
})

test('MCP returns a command result even with empty stdout', async t => {
  const { cli } = await fixture(t)
  const client = new Client({ name: 'ssh-result-test', version: '1' })
  t.after(() => client.close())
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp'] }))
  const result = await client.callTool({ name: 'vm_exec', arguments: { vm: 'windows', command: collision } })
  assert.ok(!result.isError)
  checkUnknown(JSON.parse(result.content[0].text), '')
})

test('PowerShell: a single block stops on throw, nested stdin can continue, native failures need a check', async t => {
  const { command } = await fixture(t)
  const exec = script => command('exec', 'windows', script)
  const body = "$ErrorActionPreference='Stop'\nthrow 'CHECK_FAILED'\n'FORBIDDEN_ACTION_REACHED'"
  const direct = await exec(body)
  assert.equal(direct.exitCode, 1)
  assert.equal(direct.stdout, '')
  const pipe = text => exec(`@'\n${text}\n'@ | powershell.exe -NoProfile -NonInteractive -Command -`)
  const split = await pipe(body)
  assert.match(split.stderr, /CHECK_FAILED/)
  assert.match(split.stdout, /FORBIDDEN_ACTION_REACHED/)
  assert.equal(split.exitCode, 0)
  const guarded = await pipe(`function Guard { ${body.replaceAll('\n', '; ')} }; Guard`)
  assert.equal(guarded.exitCode, 1)
  assert.equal(guarded.stdout, '')
  const native = await exec("cmd.exe /d /c exit 7\nif ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }\n'FORBIDDEN_ACTION_REACHED'")
  assert.equal(native.exitCode, 7)
  assert.equal(native.stdout, '')
  const continued = await exec("Write-Error 'CHECK_FAILED' -ErrorAction Continue")
  assert.equal(continued.exitCode, 0)
  assert.match(continued.stderr, /CHECK_FAILED/)
})
