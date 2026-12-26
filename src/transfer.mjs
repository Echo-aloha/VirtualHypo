import path from 'node:path'
import { homedir } from 'node:os'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import * as tar from 'tar'
import { checked, fail, powershell, psQuote, shQuote } from './process.mjs'
import { remote, ssh } from './ssh.mjs'

function segment(name) {
  if (!name || /[<>:"/\\|?*\x00-\x1f]|[. ]$|^\.ssh$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name))
    fail('PATH', `Unsafe component: ${name}`)
}

function windowsPath(name, guest) {
  if (!name || (guest && !/^[a-z]:[\\/]/i.test(name)) || /^(?:[\\/]{2}|[a-z]:(?![\\/]))/i.test(name))
    fail('PATH', name)
  for (const part of name.replace(/^[a-z]:/i, '').split(/[\\/]/)) {
    if (part && part !== '.') segment(part)
  }
  const full = path.win32.resolve(name)
  if (full === path.win32.parse(full).root || (!guest && !path.win32.relative(homedir(), full)))
    fail('PATH', full)
  return full
}

export function guestPath(vm, name) {
  if (vm.os === 'windows') return windowsPath(name, true)
  if (!name.startsWith('/') || /[\0\r\n]/.test(name) || name.split('/').some(p => p === '..' || p.toLowerCase() === '.ssh'))
    fail('PATH', name)
  const full = path.posix.resolve(name)
  if (full === '/') fail('PATH', full)
  return full
}

export async function local(name, create) {
  const full = windowsPath(name, false)
  let current = path.parse(full).root, info
  for (const part of full.slice(current.length).split(path.sep)) {
    segment(part)
    current = path.join(current, part)
    try { info = await lstat(current) }
    catch (e) {
      if (e.code === 'ENOENT' && create) return full
      throw e
    }
    if (info.isSymbolicLink() || !(info.isDirectory() || (info.isFile() && info.nlink === 1)))
      fail('PATH', current)
  }
  if (create) fail('EXISTS', full)
  return full
}

// Validate the entire archive, including entries the library would otherwise skip.
export async function inspect(file) {
  const seen = new Set()
  let root, directory, problem, eof
  const parser = new tar.Parser({ strict: true })
  parser.on('ignoredEntry', () => { problem = 'Unsupported tar entry' })
  parser.on('eof', () => { eof = true })
  parser.on('entry', entry => {
    try {
      const name = entry.path.replace(/^\.\//, '').replace(/\/$/, '')
      const parts = name.split('/')
      parts.forEach(segment)
      const dir = entry.type === 'Directory'
      if (!dir && !['File', 'OldFile'].includes(entry.type)) fail('ARCHIVE', entry.type)
      if (!root) { root = name; directory = dir }
      if (parts[0] !== root || (!directory && name !== root) || seen.has(name.toLowerCase()))
        fail('ARCHIVE', name)
      seen.add(name.toLowerCase())
    } catch (e) { problem = e.message }
    entry.resume()
  })
  await new Promise((resolve, reject) => {
    const input = createReadStream(file)
    input.on('error', reject)
    parser.on('error', e => { input.destroy(); reject(e) })
    parser.on('end', resolve)
    input.pipe(parser)
  })
  if (problem || !root || !eof) fail('ARCHIVE', problem ?? 'Missing root or end of archive')
  return { root, directory }
}

export async function pack(source, file) {
  let invalid
  await tar.c({
    cwd: path.dirname(source), file, strict: true, portable: true,
    filter(name, info) {
      if (path.resolve(path.dirname(source), name) === path.dirname(file)) return false
      if (/^(\.git|node_modules|\.ssh)$/i.test(path.basename(name))) return false
      if (info.isDirectory() || (info.isFile() && info.nlink === 1)) return true
      invalid = name
      return false
    }
  }, [`./${path.basename(source)}`])
  if (invalid) fail('PATH', invalid)
  return inspect(file)
}

export async function deliver(file, stage, target) {
  const { root, directory } = await inspect(file)
  const cwd = path.join(stage, 'data')
  await mkdir(cwd)
  await tar.x({ cwd, file, strict: true, noChmod: true, noMtime: true })
  await local(target, true)
  // Node rename can replace an existing file. These moves fail even on a late collision.
  await powershell(`[IO.${directory ? 'Directory' : 'File'}]::Move(${psQuote(path.join(cwd, root))},${psQuote(target)})`)
}

export async function transfer(c, vm, tool, { from, to }) {
  const push = tool === 'vm_push'
  const guest = guestPath(vm, push ? to : from)
  const host = await local(push ? from : to, !push)
  const base = push ? c.home : path.dirname(host)
  await mkdir(base, { recursive: true })
  const stage = await mkdtemp(path.join(base, '.vh-'))
  try {
    const file = path.join(stage, 'payload.tar')
    if (push) await pack(host, file)
    const size = push ? (await stat(file)).size : 0
    const linux = vm.os === 'linux'
    const script = await readFile(new URL(linux ? './transfer.sh' : './transfer.ps1', import.meta.url), 'utf8')
    const prefix = linux ? `p=${shQuote(guest)}; size=${size}\n` : `$p=${psQuote(guest)}; $size=${size}\n`
    checked(await ssh(c, vm, remote(vm, prefix + script, push), push ? { read: file } : { write: file }))
    if (!push) await deliver(file, stage, host)
    return { from, to }
  } finally { await rm(stage, { recursive: true, force: true }) }
}
