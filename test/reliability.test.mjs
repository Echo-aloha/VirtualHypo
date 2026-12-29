import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { claim } from '../src/state.mjs'
import { run } from '../src/process.mjs'
import { fixture } from './fixture.mjs'

async function failSave(cli, n, ...args) {
  const hook = `
    import fs from 'node:fs/promises'
    import { syncBuiltinESMExports } from 'node:module'
    const rename = fs.rename
    let count = 0
    fs.rename = (from, to) => {
      if (to.endsWith('state.json') && ++count === ${n})
        throw Object.assign(Error('private path'), { code: 'EPERM' })
      return rename(from, to)
    }
    syncBuiltinESMExports()`
  const r = await run(process.execPath, ['--import=data:text/javascript,' + encodeURIComponent(hook), cli, ...args])
  assert.equal(r.exitCode, 1)
  assert.equal(r.stdout, '')
  assert.doesNotMatch(r.stderr, /private path/)
  const e = JSON.parse(r.stderr)
  assert.equal(e.code, 'EPERM')
  assert.equal(e.details.state, 'UNCONFIRMED')
  return e.details
}

test('registration failure keeps the start observation and never sends a command', async t => {
  const { cli, home, cfg, save } = await fixture(t)
  cfg.vms.windows.host = 'untrusted.invalid'
  await save()
  const d = await failSave(cli, 1, 'exec', 'windows', 'exit 7')
  assert.equal(d.phase, 'register')
  assert.equal(d.localSubmission, 'NOT_SENT')
  assert.equal(d.actions[0].power, 'Running')
  assert.equal(d.result, undefined)
  await assert.rejects(readFile(home + '/attempts'), { code: 'ENOENT' })
})

test('a failed finish preserves the exit result or the independent probe error', async t => {
  const { cli, cfg, save, home } = await fixture(t)
  const d = await failSave(cli, 2, 'exec', 'windows', "'kept'; exit 7")
  assert.equal(d.phase, 'finish')
  assert.equal(d.result.exitCode, 7)
  assert.equal(d.result.stdout.trim(), 'kept')
  assert.equal(d.result.remoteEnd, undefined)
  assert.doesNotMatch(await readFile(home + '/state.json', 'utf8'), /kept|stdout/)
  cfg.vms.windows.host = 'untrusted.invalid'
  await save()
  const second = await failSave(cli, 2, 'exec', 'windows', 'exit 7')
  assert.equal(second.businessError.code, 'SSH_KEY')
  assert.equal(second.localSubmission, 'NOT_SENT')
  assert.equal(second.result, undefined)
})

test('a read projects a lost lease, then a rejected operation on another VM commits protection', async t => {
  const { cfg, home, command } = await fixture(t)
  const id = cfg.vms.windows.vmId, file = home + '/state.json'
  const key = randomUUID(), release = await claim({ home }, key)
  t.after(release)
  await command('snap', 'linux', 'create', 'existing')
  const state = JSON.parse(await readFile(file))
  state[id] = { boot: 'same', idle: 0, leases: [randomUUID(), key], until: 100 }
  const before = JSON.stringify(state)
  await writeFile(file, before)
  const [s] = await command('status', 'windows')
  assert.equal(s.activeTasks, 1)
  assert.equal(s.managed, false)
  assert.equal(s.pausePending, true)
  assert.equal(await readFile(file, 'utf8'), before)
  await assert.rejects(command('snap', 'linux', 'create', 'existing'), /SNAPSHOT_NAME/)
  const stored = JSON.parse(await readFile(file))[id]
  assert.deepEqual(stored, { boot: 'same', idle: 0, leases: [key], until: 100, paused: 'task end unconfirmed' })
})

test('invalid time values block automatic shutdown while valid zero still expires', async t => {
  const { src, cfg, home } = await fixture(t)
  const { reap } = await import(pathToFileURL(src + '/core.mjs'))
  const vm = cfg.vms.windows
  const c = { ...cfg, vms: { vm }, home, idleShutdownMinutes: 15 }
  const record = { leases: [], boot: 'same', idle: 0 }
  await writeFile(home + '/windows.json', JSON.stringify({ boot: record.boot, power: 'Running' }))
  const tick = s => reap(c, { [vm.vmId]: s })
  for (const key of ['idle', 'until']) {
    for (const value of [null, -1, 'invalid', '0', Infinity, NaN, 1e308])
      await tick({ ...record, [key]: value })
  }
  await tick({ leases: [], boot: record.boot })
  await assert.rejects(readFile(home + '/calls'), { code: 'ENOENT' })
  await tick({ ...record, until: 0 })
  assert.match(await readFile(home + '/calls', 'utf8'), /"action":"stop"/)
})
