import { randomUUID } from 'node:crypto'
import { hyperv } from './hyperv.mjs'
import { claim, locked, managed, timerRunning } from './state.mjs'
import { execute, ready, ssh, loggedIn } from './ssh.mjs'
import { transfer } from './transfer.mjs'
import { fail } from './process.mjs'

function available(s) {
  if (s.leases.length) fail('VM_BUSY', `${s.leases.length} active task(s)`)
}

async function exclusive(c, vm) {
  for (const [alias, other] of Object.entries(c.vms)) {
    if (other === vm) continue
    const { power } = await hyperv(other, 'status')
    if (!['Off', 'Saved'].includes(power)) fail('VM_BUSY', `${alias} is ${power}`)
  }
}

async function start(c, vm, s) {
  let info = await hyperv(vm, 'status')
  if (['Off', 'Saved'].includes(info.power)) {
    const previous = info.power
    delete s.boot
    await exclusive(c, vm)
    info = await hyperv(vm, 'start', { expected: previous })
    delete s.paused
    if (previous === 'Off' && info.power === 'Running') {
      if (info.boot) s.boot = info.boot
      else if (c.idleShutdownMinutes) {
        s.paused = 'Boot identity unavailable; automatic shutdown disabled for this boot'
        info.warning = s.paused
      }
    }
  } else if (info.boot && s.boot !== info.boot) {
    delete s.boot
  }
  if (info.power !== 'Running') fail('VM_STATE', info.power)
  s.idle = Date.now()
  return info
}

async function stop(vm, s) {
  available(s)
  let info = await hyperv(vm, 'status')
  if (info.power === 'Running') info = await hyperv(vm, 'stop')
  if (info.power !== 'Off') fail('VM_STATE', info.power)
  delete s.boot
  delete s.paused
  return info
}

async function snapshot(c, vm, s, { action, name }) {
  const items = await hyperv(vm, 'list')
  if (action === 'list') return items
  const matches = items.filter(item => item.name === name)
  if (action === 'create') {
    if (matches.length) fail('SNAPSHOT_NAME', 'Name already exists')
    return hyperv(vm, action, { name })
  }
  if (matches.length !== 1) fail('SNAPSHOT_NAME', 'Expected exactly one matching snapshot')
  const { id } = matches[0]
  if (action === 'delete' && items.some(item => item.parentId === id))
    fail('NOT_LEAF', name)
  if (action === 'restore') {
    available(s)
    await exclusive(c, vm)
    await stop(vm, s)
  }
  return hyperv(vm, action, { id, name })
}

async function status(c, alias, state) {
  const vm = c.vms[alias], s = state[vm.vmId]
  const { power, boot } = await hyperv(vm, 'status')
  let ssh = false, sshError
  if (power === 'Running') {
    try { ssh = await ready(c, vm, false) }
    catch (e) { sshError = e.message }
  }
  const owned = boot && s.boot === boot && c.idleShutdownMinutes && !s.paused
  const running = owned && await timerRunning(c)
  return { vm: alias, power, ssh, sshError, activeTasks: s.leases.length,
    keepAliveUntil: s.until > Date.now() ? new Date(s.until).toISOString() : null,
    managed: Boolean(running),
    warning: owned && !running ? '自动关机计时器未运行，下次非查询操作会尝试恢复。' : undefined,
    paused: s.paused }
}

async function task(c, vm, tool, args) {
  const key = randomUUID(), release = await claim(c, key)
  let registered = false, uncertain = false, warning
  try {
    await locked(c, async state => {
      const s = state[vm.vmId]
      const info = await start(c, vm, s)
      warning = info.warning
      s.leases.push(key)
    })
    registered = true
    await ready(c, vm)
    let result
    if (tool === 'vm_exec') result = await execute(c, vm, args)
    else if (tool === 'ssh') result = await ssh(c, vm, null, { interactive: true })
    else result = await transfer(c, vm, tool, args)
    uncertain = result.remoteEnd === 'unknown'
    return warning ? { ...result, warning } : result
  } finally {
    try {
      if (registered) await locked(c, state => {
        const s = state[vm.vmId]
        s.leases = s.leases.filter(id => id !== key)
        if (!s.leases.length) s.idle = Date.now()
        if (uncertain) s.paused = 'remote end unknown'
      })
    } finally { release() }
  }
}

export async function invoke(config, tool, args) {
  // Registration and cleanup share one warning, scoped to this call. A timer
  // failure must not discard a command result or mask the original error.
  const c = { ...config }
  try {
    const result = await dispatch(c, tool, args)
    if (c.timerWarning) result.warning = [result.warning, c.timerWarning].filter(Boolean).join(' ')
    return result
  } catch (e) {
    if (c.timerWarning) e.message += ' ' + c.timerWarning
    throw e
  }
}

async function dispatch(c, tool, args) {
  const { vm: alias, action } = args
  if (alias !== undefined && !Object.hasOwn(c.vms, alias)) fail('UNKNOWN_VM', alias)
  if (tool === 'vm_control' && action === 'status') {
    const names = alias === undefined ? Object.keys(c.vms) : [alias]
    return locked(c, state => Promise.all(names.map(name => status(c, name, state))), 'read')
  }
  const vm = c.vms[alias]
  if (!vm) fail('UNKNOWN_VM', 'vm required')
  if (tool !== 'vm_control' && tool !== 'vm_snapshot') return task(c, vm, tool, args)
  return locked(c, async state => {
    const s = state[vm.vmId]
    if (tool === 'vm_snapshot') return snapshot(c, vm, s, args)
    if (action === 'keep_alive') {
      s.until = Date.now() + args.minutes * 60000
      return { keepAliveUntil: new Date(s.until).toISOString() }
    }
    if (action === 'restart') {
      await exclusive(c, vm)
      await stop(vm, s)
    }
    return action === 'stop' ? stop(vm, s) : start(c, vm, s)
  }, action === 'list' ? 'read' : 'write')
}

export async function reap(c, state) {
  let delay = 30000
  for (const vm of managed(c, state)) {
    const s = state[vm.vmId]
    if (s.leases.length) continue
    const left = Math.max(s.idle + c.idleShutdownMinutes * 60000, s.until || 0) - Date.now()
    if (left > 0) { delay = Math.min(delay, left); continue }
    try {
      const { boot, power } = await hyperv(vm, 'status')
      if (['Off', 'Saved'].includes(power) || (boot && s.boot !== boot)) { delete s.boot; continue }
      if (power !== 'Running' || !boot || await loggedIn(c, vm)) continue
      const result = await hyperv(vm, 'stop', { expected: boot })
      if (result.power === 'Off') delete s.boot
    } catch { /* Inconclusive observations are retried on the next tick. */ }
  }
  return managed(c, state).length ? delay : 0
}
