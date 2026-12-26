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

export async function locked(c, fn, mode = 'write') {
  let unlock
  while (!(unlock = await claim(c, 'lock'))) await sleep(40)
  try {
    const file = path.join(c.home, 'state.json')
    let state = {}
    try { state = JSON.parse(await readFile(file, 'utf8')) }
    catch (e) { if (e.code !== 'ENOENT') throw e }
    for (const { vmId } of Object.values(c.vms)) {
      const s = state[vmId] ??= { leases: [] }
      const count = s.leases.length
      const active = []
      for (const key of s.leases) if (await live(c, key)) active.push(key)
      s.leases = active
      if (count && !active.length) s.idle = Date.now()
    }
    if (mode === 'read') return await fn(state)
    try {
      return await fn(state)
    } finally {
      const tmp = file + '.' + randomUUID()
      await writeFile(tmp, JSON.stringify(state), { flag: 'wx' })
      await rename(tmp, file)
      if (mode === 'write' && managed(c, state).length && !c.timerWarning) {
        try { await ensureTimer(c) }
        catch (e) { c.timerWarning = `TIMER_START: 自动关机计时器启动未确认，请检查虚拟机状态。 ${e.message}` }
      }
    }
  } finally { unlock() }
}

export function managed(c, state) {
  return Object.values(c.vms).filter(vm => {
    const s = state[vm.vmId]
    return c.idleShutdownMinutes && s.boot && !s.paused
  })
}
