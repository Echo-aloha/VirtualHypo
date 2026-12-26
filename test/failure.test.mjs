import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { homedir } from 'node:os'
import { mkdir, readFile, writeFile, link, symlink, readdir } from 'node:fs/promises'
import { Header } from 'tar'
import { bootstrap, sshArgs } from '../src/ssh.mjs'
import { run, checked } from '../src/process.mjs'
import { deliver, guestPath, local, pack } from '../src/transfer.mjs'
import { fixture } from './fixture.mjs'

for (const vm of ['windows', 'linux']) {
  test(`${vm}: nonzero, shared 64 KiB, truncated input, timeout pauses only this VM`, async t => {
    const { home, cfg, command } = await fixture(t)
    const win = vm === 'windows'
    const exec = (...args) => command('exec', vm, ...args)
    const script = win ? '[Console]::Error.WriteLine("err"); Write-Output $env:MSG; exit 7' :
      'echo err >&2; echo "$MSG"; exit 7'
    const msg = "‘中文’ '$"
    const nonzero = await exec(script, '--env', JSON.stringify({ MSG: msg }))
    assert.equal(nonzero.exitCode, 7)
    assert.equal(nonzero.timedOut, false)
    assert.equal(nonzero.stdout.trim(), msg)
    assert.equal(nonzero.stderr.trim(), 'err')
    const large = await exec(win ? `[Console]::Write('a'*50000); [Console]::Error.Write('b'*80000)` :
      'head -c 50000 /dev/zero; head -c 80000 /dev/zero >&2')
    assert.equal(large.exitCode, 0)
    assert.equal(large.truncated, true)
    assert.equal(Buffer.byteLength(large.stdout + large.stderr), 65536)
    const b = bootstrap({ os: vm }, { command: 'echo SHOULD_NOT_RUN\nexit 0' })
    const result = await run(win ? 'powershell.exe' : 'wsl.exe',
      win ? b.command.split(' ').slice(1) : ['--exec','bash','-c', b.command],
      { input: b.input.subarray(0, -1) })
    assert.equal(result.exitCode, 125)
    assert.equal(result.stdout, '')
    const timeout = await exec(win ? 'Start-Sleep 3' : 'sleep 3', '--timeout', '1')
    assert.equal(timeout.timedOut, true)
    assert.equal(timeout.remoteEnd, 'unknown')
    assert.equal(timeout.truncated, false)
    const state = JSON.parse(await readFile(home + '/state.json'))
    assert.ok(state[cfg.vms[vm].vmId].paused)
    assert.equal(Object.values(state).filter(s => s.paused).length, 1)
    assert.equal((await exec('exit 0')).exitCode, 0)
    t.diagnostic('exit 7 | 65536 bytes truncated | incomplete script exit 125 | timeout remoteEnd unknown')
  })
}

test('Windows bootstrap consumes a large UTF-8 script through redirected stdin', async () => {
  const b = bootstrap({ os: 'windows' }, { command: '#' + '样本'.repeat(175000) + '\n"已读完"' })
  const r = await run('powershell.exe', b.command.split(' ').slice(1), { input: b.input, timeout: 15000 })
  assert.equal(checked(r).trim(), '已读完')
})

test('invalid UTF-8 cannot expand the response past 64 KiB', async () => {
  const r = await run(process.execPath, ['-e', 'process.stdout.write(Buffer.alloc(65536,255))'])
  assert.ok(Buffer.byteLength(r.stdout + r.stderr) <= 65536)
  assert.equal(r.truncated, true)
})

test('OpenSSH resolves only the configured identity and dedicated trust file offline', async () => {
  const c = { home: path.resolve('.scratch/path with space'), sshKey: path.resolve('package.json') }
  const args = sshArgs(c, { host: 'example.invalid', port: 2222, user: 'dev' })
  const out = checked(await run('ssh.exe', ['-G', ...args]))
  assert.match(out, /stricthostkeychecking (?:true|yes)/)
  assert.match(out, /globalknownhostsfile none/)
  assert.match(out, /userknownhostsfile .*path with space\/known_hosts/)
  assert.match(out, /port 2222/)
  assert.match(out, /identityagent none/)
  assert.ok(out.split('\n').filter(x => x.startsWith('identityfile ')).every(x => ['none', c.sshKey].includes(x.slice(13).trim())))
})

test('reject root, home, .ssh, path traversal, junction and hard link', async t => {
  const { home } = await fixture(t)
  for (const p of [path.parse(home).root, homedir(), home + '/.SSH/x', home + '/../x', home + '/x:stream'])
    await assert.rejects(local(p, true), { code: 'PATH' })
  for (const p of ['/', '/tmp/../x', '/tmp/.ssh/file', 'relative'])
    assert.throws(() => guestPath({ os: 'linux' }, p), { code: 'PATH' })
  for (const p of ['C:\\', 'C:\\.ssh\\x', 'C:relative', 'C:\\temp\\..\\x'])
    assert.throws(() => guestPath({ os: 'windows' }, p), { code: 'PATH' })
  const dir = home + '/source'
  await mkdir(dir)
  await symlink(home + '/src', dir + '/junction', 'junction')
  await assert.rejects(local(dir + '/junction/test', true), { code: 'PATH' })
  await link(home + '/config.json', dir + '/hard')
  await assert.rejects(local(dir + '/hard'), { code: 'PATH' })
  await assert.rejects(pack(dir, home + '/archive.tar'), { code: 'PATH' })
})

test('invalid archives blocked before extraction and existing targets preserved', async t => {
  const { home } = await fixture(t)
  const target = home + '/target', stage = home + '/stage'
  await mkdir(stage)
  const file = stage + '/archive'
  const header = (name, type, linkpath) => {
    const h = new Header({ path: name, type, size: 0, mode: 0o644, linkpath })
    h.encode()
    return h.block
  }
  await writeFile(target, 'original')
  const root = header('root/', 'Directory')
  for (const entry of [
    header('root/../../target', 'File'), header('root/.ssh/key', 'File'),
    header('/absolute', 'File'), header('root/C:stream', 'File'), header('root/x', 'FIFO'),
    header('root/link', 'SymbolicLink', '../../target'), header('root/hard', 'Link', 'root/file')
  ]) {
    await writeFile(file, Buffer.concat([root, entry, Buffer.alloc(1024)]))
    await assert.rejects(deliver(file, stage, target + '.new'), { code: 'ARCHIVE' })
    assert.deepEqual(await readdir(stage), ['archive'])
  }
  await writeFile(file, root)
  await assert.rejects(deliver(file, stage, target + '.new'))
  await pack(target, file)
  await assert.rejects(deliver(file, stage, target), { code: 'EXISTS' })
  assert.equal(await readFile(target, 'utf8'), 'original')
  await assert.rejects(readFile(target + '.new'), /ENOENT/)
})
