import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { fixture, unix } from './fixture.mjs'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')

for (const os of ['windows', 'linux']) test(`CLI ${os} round trip (local shells, fake VM and SSH)`, async t => {
  const { home, command } = await fixture(t)
  const src = path.join(home, '项目 1'), dst = path.join(home, '目标 2')
  const out = path.join(home, '回传 3')
  const guest = os === 'linux' ? unix(dst) : dst
  const data = Buffer.from(Array.from({ length: 100000 }, (_, i) => i % 256))
  await mkdir(src)
  await mkdir(dst)
  await mkdir(path.join(src, '空目录'))
  await writeFile(path.join(src, '中文 file.bin'), data)
  await writeFile(path.join(dst, 'kept'), 'ok')
  await writeFile(path.join(dst, '中文 file.bin'), 'old')
  for (const name of ['.ssh', '.git', 'node_modules']) await mkdir(path.join(src, name))
  assert.equal((await command('status', os))[0].power, 'Off')
  await command('push', os, src, guest)
  const script = os === 'linux' ? `cp '中文 file.bin' result; printf %s "$MSG"` :
    `Copy-Item -LiteralPath '中文 file.bin' result; Write-Output $env:MSG`
  const r = await command('exec', os, script, '--cwd', guest, '--env', JSON.stringify({ MSG: "好 ' $!" }))
  assert.equal(r.exitCode, 0, JSON.stringify(r))
  assert.equal(r.stdout.trim(), "好 ' $!")
  await command('pull', os, guest, out)
  assert.deepEqual((await readdir(out)).sort(), ['kept', 'result', '中文 file.bin', '空目录'])
  assert.equal(hash(await readFile(path.join(out, 'result'))), hash(data))
  assert.equal(await readFile(path.join(out, 'kept'), 'utf8'), 'ok')
  await assert.rejects(command('pull', os, guest, out), /EXISTS/)
  assert.equal(hash(await readFile(path.join(out, 'result'))), hash(data))
  await command('stop', os)
  t.diagnostic('SHA256 ' + hash(data))
})
