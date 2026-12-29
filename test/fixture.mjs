import path from 'node:path'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { run } from '../src/process.mjs'
import assert from 'node:assert/strict'

export const unix = p => p.replace(/^([A-Za-z]):/, (_, d) => '/mnt/' + d.toLowerCase()).replaceAll('\\', '/')

export async function fixture(t) {
  await mkdir('.scratch', { recursive: true })
  const home = await mkdtemp(path.resolve('.scratch/test-'))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }))
  const src = path.join(home, 'src')
  const cli = path.join(src, 'cli.mjs')
  const cfg = { idleShutdownMinutes: 0, sshKey: path.join(home, 'fake-key'), vms: {} }
  for (const os of ['linux', 'windows']) {
    cfg.vms[os] = { vmId: randomUUID(), os, host: 'example.invalid', user: 'test' }
  }
  const save = () => writeFile(path.join(home, 'config.json'), JSON.stringify(cfg))
  await save()
  await cp('src', src, { recursive: true })
  async function substitute(file, pattern, replacement) {
    const name = path.join(src, file)
    const original = await readFile(name, 'utf8')
    const updated = original.replace(pattern, () => replacement)
    assert.notEqual(original, updated)
    await writeFile(name, updated)
  }
  await substitute('config.mjs', /export const home = .*/, 'export const home = ' + JSON.stringify(home))
  await cp('test/fake-hyperv.mjs', path.join(src, 'hyperv.mjs'))
  // Keep the real SSH result classification. Substitute only the external process.
  await substitute('ssh.mjs', "run('ssh.exe', args, options)", 'localSsh(c, vm, command, options)')
  await substitute('ssh.mjs', /export async function loggedIn[\s\S]+/, `
async function localSsh(c, vm, command, options) {
  if (vm.host === 'untrusted.invalid') {
    const { appendFile } = await import('node:fs/promises')
    await appendFile(path.join(c.home, 'attempts'), options.input ? 'exec' : 'probe')
    return { exitCode: 255, stderr: 'Host key verification failed.' }
  }
  if (!command) return run(process.execPath, ['-e', 'setTimeout(()=>{},1500)'])
  if (vm.os === 'linux') return run('wsl.exe', ['--exec','bash','--noprofile','--norc','-c',command], options)
  return run('powershell.exe', command.split(' ').slice(1), options)
}

export async function loggedIn(c, vm) {
  const {existsSync} = await import('node:fs')
  return existsSync(path.join(c.home, 'login'))
}`)
  const command = async (...args) => {
    // JSON may expand every returned NUL into a six-character escape.
    const r = await run(process.execPath, [cli, ...args], { timeout: 30000, limit: 512 * 1024 })
    if (r.exitCode !== 0) throw new Error(r.stderr || 'CLI timeout')
    return JSON.parse(r.stdout)
  }
  return { home, cli, cfg, save, command, src }
}
