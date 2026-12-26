import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile, writeFile, rm } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { fixture } from './fixture.mjs'
import { claim, timerRunning } from '../src/state.mjs'

const json = async file => JSON.parse(await readFile(file, 'utf8'))
const calls = async home => (await readFile(home + '/calls', 'utf8')).trim().split('\n').map(v => JSON.parse(v))
async function until(condition) {
  for (let i = 0; i < 100; i++) {
    if (await condition()) return
    await sleep(100)
  }
  assert.fail('Condition not met')
}

test('two CLI clients, VM_BUSY, interactive lease and crash recovery', async t => {
  const { home, cfg, cli, command } = await fixture(t)
  const file = home + '/state.json'
  const leases = async () => (await json(file))[cfg.vms.windows.vmId].leases
  await command('snap', 'windows', 'create', 'base')
  const client = spawn(process.execPath, [cli, 'exec', 'windows', 'Start-Sleep 8'], { windowsHide: true, stdio: 'ignore' })
  const exit = once(client, 'exit')
  t.after(() => client.kill())
  await until(async () => (await leases()).length === 1)
  const second = command('exec', 'windows', 'exit 4')
  await until(async () => (await leases()).length === 2)
  assert.equal((await second).exitCode, 4)
  assert.equal((await leases()).length, 1)
  await assert.rejects(command('start', 'linux'), /VM_BUSY.*windows/)
  for (const args of [['stop','windows'], ['restart','windows'], ['snap','windows','restore','base']])
    await assert.rejects(command(...args), /VM_BUSY/)
  client.kill()
  await exit
  const old = await readFile(file, 'utf8')
  assert.equal((await command('status', 'windows'))[0].activeTasks, 0)
  assert.equal(await readFile(file, 'utf8'), old)
  await command('stop', 'windows')
  assert.deepEqual(await leases(), [])
  const interactive = spawn(process.execPath, [cli, 'ssh', 'windows'], { windowsHide: true, stdio: 'ignore' })
  const closed = once(interactive, 'exit')
  await until(async () => (await leases()).length === 1)
  await assert.rejects(command('stop', 'windows'), /VM_BUSY/)
  assert.equal((await closed)[0], 0)
  assert.deepEqual(await leases(), [])
})

test('snapshot A to B, exact names, ancestor restore, leaf only, GUID and call order', async t => {
  const { home, command, cfg } = await fixture(t)
  const file = home + '/linux.json'
  const snap = (...args) => command('snap', 'linux', ...args)
  await command('start', 'linux')
  const set = async data => writeFile(file, JSON.stringify({ ...await json(file), data }))
  await set('A')
  await snap('create', 'Base [1]')
  await set('B')
  await snap('create', 'child')
  const [base, child] = await snap('list')
  await assert.rejects(snap('create', base.name), /SNAPSHOT_NAME/)
  for (const bad of ['Base*', 'base [1]', 'Base']) await assert.rejects(snap('restore', bad), /SNAPSHOT_NAME/)
  await assert.rejects(snap('delete', base.name), /NOT_LEAF/)
  assert.equal((await json(file)).data, 'B')
  assert.equal((await snap('restore', base.name)).power, 'Off')
  assert.equal((await json(file)).data, 'A')
  const log = await calls(home)
  assert.deepEqual(log.slice(-5).map(c => c.action), ['list', 'status', 'status', 'stop', 'restore'])
  assert.deepEqual(log.at(-1), { action: 'restore', vmId: cfg.vms.linux.vmId, id: base.id, name: base.name })
  await snap('delete', child.name)
  assert.equal((await calls(home)).at(-1).id, child.id)
  assert.deepEqual(await snap('list'), [base])
  await command('start', 'windows')
  await assert.rejects(snap('restore', base.name), /VM_BUSY.*windows/)
  assert.equal((await calls(home)).filter(c => c.action === 'restore').length, 1)
})

test('Saved: explicit and on-demand resume, cross-VM conflict and checkpoint return state', async t => {
  const { home, command, cfg, save } = await fixture(t)
  const vm = home + '/windows.json', id = cfg.vms.windows.vmId
  const state = home + '/state.json'
  const saved = { power: 'Saved', snapshots: [{ id: 's1', name: 'memory', restorePower: 'Saved' }] }
  cfg.idleShutdownMinutes = 1
  await save()
  await writeFile(vm, JSON.stringify(saved))
  await writeFile(home + '/linux.json', JSON.stringify({ power: 'Running' }))
  await assert.rejects(command('start', 'windows'), /VM_BUSY.*linux/)
  await rm(home + '/linux.json')
  await writeFile(state, JSON.stringify({ [id]: { leases: [], boot: 'obsolete' } }))
  assert.equal((await command('start', 'windows')).power, 'Running')
  assert.equal((await json(state))[id].boot, undefined)
  assert.equal((await command('status', 'windows'))[0].managed, false)
  await command('start', 'windows')
  assert.equal((await command('snap', 'windows', 'restore', 'memory')).power, 'Saved')
  assert.equal((await command('start', 'windows')).power, 'Running')
  await writeFile(vm, JSON.stringify(saved))
  assert.equal((await command('exec', 'windows', 'exit 6')).exitCode, 6)
  assert.equal((await json(state))[id].boot, undefined)
  const starts = (await calls(home)).filter(c => c.action === 'start')
  assert.deepEqual(starts.map(c => c.expected), ['Saved', 'Saved', 'Saved'])
  await writeFile(vm, JSON.stringify({ power: 'Paused' }))
  await assert.rejects(command('start', 'windows'), /VM_STATE.*Paused/)
})

test('missing boot identity reports a warning, allows commands and never claims a running VM', async t => {
  const { home, cfg, save, command } = await fixture(t)
  cfg.idleShutdownMinutes = 1
  await save()
  const file = home + '/windows.json'
  await writeFile(file, JSON.stringify({ power: 'Off', noIdentity: true }))
  const start = await command('start', 'windows')
  assert.equal(start.power, 'Running')
  assert.match(start.warning, /automatic shutdown disabled/)
  assert.equal((await command('status', 'windows'))[0].paused, start.warning)
  await command('stop', 'windows')
  const result = await command('exec', 'windows', 'exit 0')
  assert.equal(result.exitCode, 0)
  assert.equal(result.warning, start.warning)
  await writeFile(file, JSON.stringify({ power: 'Running', boot: 'now-visible' }))
  await command('start', 'windows')
  assert.equal((await json(home + '/state.json'))[cfg.vms.windows.vmId].boot, undefined)
  assert.equal((await command('status', 'windows'))[0].managed, false)
})

test('manual start, keep-alive, login, unknown and changed boot, pause and idle recheck', async t => {
  const { src, home, cfg, command } = await fixture(t)
  const { reap } = await import(pathToFileURL(src + '/core.mjs'))
  const id = cfg.vms.windows.vmId
  const file = home + '/windows.json'
  const power = boot => writeFile(file, JSON.stringify({ power: 'Running', boot }))
  const keep = await command('keep_alive', 'windows', '5')
  assert.equal((await command('status', 'windows'))[0].keepAliveUntil, keep.keepAliveUntil)
  await command('keep_alive', 'linux', '0.00001')
  const before = await readFile(home + '/state.json', 'utf8')
  assert.equal((await command('status', 'linux'))[0].keepAliveUntil, null)
  assert.equal(await readFile(home + '/state.json', 'utf8'), before)
  await assert.rejects(readFile(file), /ENOENT/)
  await power('manual')
  await command('start', 'windows')
  const state = await json(home + '/state.json'), s = state[id]
  const c = { ...cfg, home, idleShutdownMinutes: 1 }
  assert.equal(s.boot, undefined)
  assert.equal(await reap(c, state), 0)
  s.boot = 'vh'
  s.idle = 0
  await power('vh')
  assert.ok(await reap(c, state) > 0)
  s.until = 0
  s.leases.push('active')
  assert.ok(await reap(c, state) > 0)
  s.leases = []
  await writeFile(home + '/login', '')
  assert.ok(await reap(c, state) > 0)
  await rm(home + '/login')
  await power(null)
  assert.ok(await reap(c, state) > 0)
  await power('manual-again')
  assert.equal(await reap(c, state), 0)
  assert.equal(s.boot, undefined)
  await power('vh2')
  s.boot = 'vh2'
  s.paused = 'remote end unknown'
  assert.equal(await reap(c, state), 0)
  delete s.paused
  assert.equal(await reap({ ...c, idleShutdownMinutes: 0 }, state), 0)
  assert.equal((await calls(home)).some(c => c.action === 'stop'), false)
  assert.equal(await reap(c, state), 0)
  assert.equal((await json(file)).power, 'Off')
  assert.equal((await calls(home)).at(-1).expected, 'vh2')
})

test('lost timer: status stays read-only, next use launches temporary timer and mock stop', async t => {
  const { home, cfg, command, save } = await fixture(t)
  cfg.idleShutdownMinutes = 0.005
  await save()
  const release = await claim({ home }, 'timer')
  const started = await command('start', 'windows')
  release()
  assert.ok(started.boot)
  assert.equal((await json(home + '/state.json'))[cfg.vms.windows.vmId].boot, started.boot)
  const [missing] = await command('status', 'windows')
  assert.equal(missing.managed, false)
  assert.match(missing.warning, /计时器未运行/)
  await sleep(500)
  assert.equal((await json(home + '/windows.json')).power, 'Running')
  await command('keep_alive', 'windows', '0.005')
  await until(async () => (await json(home + '/windows.json')).power === 'Off')
  await until(async () => {
    const unlock = await claim({ home }, 'lock')
    if (unlock) unlock()
    return !!unlock
  })
})

test('concurrent writers start one ready timer, which exits after idle', async t => {
  const { home, cfg, src, command, save } = await fixture(t)
  cfg.idleShutdownMinutes = 0.05
  await save()
  const timer = src + '/timer.mjs'
  const log = home + '/timers'
  const original = await readFile(timer, 'utf8')
  await writeFile(timer, `import { appendFileSync } from 'node:fs'
appendFileSync(${JSON.stringify(log)}, process.pid + '\\n')
` + original)
  const starts = await Promise.all(Array.from({ length: 3 }, () => command('start', 'windows')))
  assert.ok(starts.every(result => result.boot && !result.warning))
  assert.equal(await timerRunning({ home }), true)
  assert.equal((await command('status', 'windows'))[0].managed, true)
  await until(async () => !await timerRunning({ home }))
  assert.equal((await json(home + '/windows.json')).power, 'Off')
  assert.equal((await readFile(log, 'utf8')).trim().split('\n').length, 1)
  assert.equal((await calls(home)).filter(c => c.action === 'stop').length, 1)
})

test('failed creation preserves command results, errors and future recovery', async t => {
  const { home, cfg, src, command, save } = await fixture(t)
  cfg.idleShutdownMinutes = 1
  await save()
  const file = src + '/process.mjs'
  const original = await readFile(file, 'utf8')
  await writeFile(file, original.replace('const start = Date.now()', `
    if (file === 'powershell.exe' && Buffer.from(args.at(-1), 'base64').toString('utf16le').includes('Win32_ProcessStartup'))
      return { exitCode: 0, stdout: '2', stderr: '' }
    const start = Date.now()`))
  const result = await command('exec', 'windows', "'kept'; exit 7")
  assert.equal(result.exitCode, 7)
  assert.equal(result.stdout.trim(), 'kept')
  assert.match(result.warning, /TIMER_START.*returned 2/)
  assert.equal((await json(home + '/state.json'))[cfg.vms.windows.vmId].leases.length, 0)
  await assert.rejects(command('start', 'linux'), /VM_BUSY.*TIMER_START/)
  assert.equal(await timerRunning({ home }), false)
  await writeFile(file, original)
  cfg.idleShutdownMinutes = 0.005
  await save()
  await command('keep_alive', 'windows', '0.005')
  await until(async () => (await json(home + '/windows.json')).power === 'Off')
})

test('process creation alone does not confirm readiness', async t => {
  const { home, cfg, src, command, save } = await fixture(t)
  cfg.idleShutdownMinutes = 1
  await save()
  await writeFile(src + '/timer.mjs', 'process.exit(1)')
  const result = await command('start', 'windows')
  assert.equal(result.power, 'Running')
  assert.match(result.warning, /TIMER_START.*not become ready/)
  assert.equal(await timerRunning({ home }), false)
  assert.equal((await command('status', 'windows'))[0].managed, false)
})
