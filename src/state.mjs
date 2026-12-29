import net from 'node:net'
import path from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { readFile, writeFile, rename } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { checked, psArgs, psInit, psQuote, run } from './process.mjs'

function pipeName(c, key) {
  const scope = createHash('sha256').update(c.home.toLowerCase()).digest('hex')
  return `\\\\.\\pipe\\vh-${scope}-${key}`
}

// Windows frees a pipe on process death. A fresh random pipe identifies each lease.
export async function claim(c, key) {
  const server = net.createServer(socket => socket.destroy())
  return new Promise((resolve, reject) => {
    server.once('error', error => error.code === 'EADDRINUSE' ? resolve(null) : reject(error))
    server.listen(pipeName(c, key), () => resolve(() => server.close()))
  })
}

// Never claim the timer pipe to probe readiness: that could exclude the starting timer.
export function timerRunning(c) {
  return new Promise(resolve => {
    const socket = net.connect(pipeName(c, 'timer'))
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })
}

async function ensureTimer(c) {
  if (await timerRunning(c)) return
  // A detached child still belongs to the MCP job. Ask local WMI to start
  // the same short-lived timer as the calling user, outside that job.
  const script = fileURLToPath(new URL('./timer.mjs', import.meta.url))
  const command = `"${process.execPath}" "${script}" "${c.home}"`
  const launch = `
$startup = New-CimInstance Win32_ProcessStartup -ClientOnly -Property @{ShowWindow=[uint16]0}
$p = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
  CommandLine = ${psQuote(command)}
  ProcessStartupInformation = $startup
}
$p.ReturnValue`
  const code = checked(await run('powershell.exe', psArgs(psInit + launch), { timeout: 10000 })).trim()
  if (code !== '0') throw Error(`Win32_Process.Create returned ${code}`)
  // The child claims its pipe before waiting for the global lock we still hold.
  for (let i = 0; i < 100; i++) {
    if (await timerRunning(c)) return
    await sleep(50)
  }
  throw Error('timer did not become ready')
}

async function live(c, key) {
  const release = await claim(c, key)
  if (!release) return true
  release()
  return false
}

// Missing until is valid. Reject coercion, invalid ISO dates and overflow before comparing.
export function validTime(n) {
  return Number.isFinite(n) && n >= 0 && n <= 8640000000000000
}

export function deadline(c, s) {
  const minutes = c.idleShutdownMinutes
  const until = Object.hasOwn(s, 'until') ? s.until : 0
  if (!validTime(s.idle) || !validTime(until) || !Number.isFinite(minutes) || minutes < 0) return null
  const due = s.idle + minutes * 60000
  return validTime(due) ? Math.max(due, until) : null
}

export async function locked(c, fn, mode = 'write') {
  const phase = mode === 'write' ? 'control' : mode === 'read' ? 'query' : mode
  let unlock, original, result, step = 'lock'
  try {
    while (!(unlock = await claim(c, 'lock'))) await sleep(40)
    step = 'read'
    const file = path.join(c.home, 'state.json')
    let state = {}
    try { state = JSON.parse(await readFile(file, 'utf8')) }
    catch (e) { if (e.code !== 'ENOENT' || mode === 'finish') throw e }
    step = 'leases'
    if (!state || typeof state !== 'object' || Array.isArray(state)) throw Error('Invalid state')
    for (const { vmId } of Object.values(c.vms)) {
      if (!Object.hasOwn(state, vmId)) state[vmId] = { leases: [] }
      const s = state[vmId]
      if (!Array.isArray(s?.leases)) throw Error('Invalid leases')
      const active = []
      for (const key of s.leases) {
        if (typeof key !== 'string' || !key) throw Error('Invalid lease')
        if (await live(c, key)) active.push(key)
      }
      // Any writer may be first after a crash. Commit the pause and removal together.
      if (active.length !== s.leases.length && s.boot && !s.paused) {
        s.paused = 'task end unconfirmed'
        if (mode === 'read') s.pausePending = true
      }
      s.leases = active
    }
    step = 'callback'
    if (mode === 'read') return await fn(state)
    try { result = await fn(state) }
    catch (e) {
      if (mode === 'finish') throw e
      original = e
    }
    step = 'write'
    const tmp = file + '.' + randomUUID()
    await writeFile(tmp, JSON.stringify(state), { flag: 'wx' })
    step = 'rename'
    await rename(tmp, file)
    step = 'committed'
    if (mode !== 'timer' && managed(c, state).length && !c.timerWarning) {
      try { await ensureTimer(c) }
      catch (e) { c.timerWarning = `TIMER_START: 自动关机计时器启动未确认，请检查虚拟机状态。 ${e.message}` }
    }
    if (original) throw original
    return result
  } catch (e) {
    if (step === 'committed' || (mode === 'read' && step === 'callback')) {
      e.details = { phase, state: step === 'committed' ? 'CONFIRMED' : 'READ_ONLY' }
      throw e
    }
    // Do not expose file paths, raw JSON or the arguments of a rejected operation.
    const error = new Error(`State ${step} failed during ${phase}`, { cause: e })
    error.code = e.code ?? 'ERROR'
    error.details = { phase, step, state: mode === 'read' ? 'READ_ONLY' : 'UNCONFIRMED' }
    if (original) error.businessError = original
    if (c.actions?.length) error.details.actions = c.actions
    throw error
  } finally { unlock?.() }
}

export function managed(c, state) {
  return Object.values(c.vms).filter(vm => {
    const s = state[vm.vmId]
    return c.idleShutdownMinutes && s.boot && !s.paused && deadline(c, s) !== null
  })
}
