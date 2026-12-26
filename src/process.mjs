import { spawn } from 'node:child_process'
import { pipeline } from 'node:stream/promises'
import { createReadStream, createWriteStream } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'

export function fail(code, message) {
  throw Object.assign(new Error(message), { code })
}

export function checked(r) {
  if (r.timedOut || r.exitCode !== 0)
    fail(r.timedOut ? 'TIMEOUT' : 'PROCESS', r.stderr.trim() || `Exit ${r.exitCode}`)
  return r.stdout
}

// Both streams must be drained even after the shared return budget is spent.
export async function run(file, args, { input, read, write, timeout, interactive, limit = 65536 } = {}) {
  const start = Date.now()
  let remaining = limit
  const child = spawn(file, args, { windowsHide: !interactive, stdio: interactive ? 'inherit' : 'pipe' })
  let timedOut = false, truncated = false
  const timer = timeout && setTimeout(() => {
    timedOut = true
    child.kill()
  }, timeout)
  const done = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  const io = [done]
  function collect(stream) {
    const decoder = new StringDecoder()
    let out = ''
    stream.on('data', buf => {
      if (buf.length > limit) truncated = true
      out += decoder.write(buf.subarray(0, limit))
      limit = Math.max(0, limit - buf.length)
    })
    return () => {
      if (!truncated) out += decoder.end()
      // Invalid UTF-8 can expand into multi-byte replacement characters.
      const bytes = Buffer.byteLength(out)
      if (bytes > remaining) {
        truncated = true
        out = new StringDecoder().write(Buffer.from(out).subarray(0, remaining))
      }
      remaining = Math.max(0, remaining - bytes)
      return out
    }
  }
  const stderr = interactive ? () => '' : collect(child.stderr)
  const stdout = interactive || write ? () => '' : collect(child.stdout)
  if (write) io.push(pipeline(child.stdout, createWriteStream(write, { flags: 'wx' })))
  if (read) io.push(pipeline(createReadStream(read), child.stdin))
  else if (!interactive) {
    child.stdin.on('error', e => { if (e.code !== 'EPIPE') child.kill() })
    child.stdin.end(input)
  }
  const [exit, ...streams] = await Promise.allSettled(io)
  clearTimeout(timer)
  if (exit.status === 'rejected') throw exit.reason
  for (const s of streams) if (s.status === 'rejected' && exit.value === 0) throw s.reason
  return { exitCode: exit.value, stdout: stdout(), stderr: stderr(),
    durationMs: Date.now() - start, timedOut, truncated }
}

export function psArgs(script) {
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')]
}

// PS 5.1 also treats curly single quotes as string delimiters.
export const psQuote = s => /[\u2018-\u201b]/.test(s)
  ? "([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + Buffer.from(s).toString('base64') + "')))"
  : "'" + s.replaceAll("'", "''") + "'"
export const shQuote = s => "'" + s.replaceAll("'", "'\\''") + "'"
export const psInit = `$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding = $OutputEncoding = New-Object Text.UTF8Encoding($false)
`

export async function powershell(script) {
  const r = await run('powershell.exe', psArgs(psInit + script), { limit: 4 * 1024 * 1024 })
  if (r.truncated) fail('POWERSHELL', 'PowerShell response truncated')
  return checked(r)
}
