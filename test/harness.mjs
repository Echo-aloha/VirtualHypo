// Drive the installed Codex app-server directly. No model turn, credentials or VM.
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import { once } from 'node:events'

const exe = process.argv[2] || 'codex.exe'
console.log(execFileSync(exe, ['--version'], { encoding: 'utf8' }).trim())
await mkdir('.scratch', { recursive: true })
const home = await mkdtemp(path.resolve('.scratch/harness-'))
const profile = path.join(home, '.virtualhypo-next')
await mkdir(profile)
await writeFile(path.join(profile, 'config.json'), JSON.stringify({ sshKey: path.join(home, 'unused'), vms: {} }))
const trace = path.join(home, 'stdout.jsonl')
const tap = path.join(home, 'tap.mjs')
await writeFile(tap, `import { appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
if (homedir() !== ${JSON.stringify(home)}) throw Error('Profile isolation failed')
const write = process.stdout.write.bind(process.stdout)
process.stdout.write = (chunk, ...args) => {
  appendFileSync(${JSON.stringify(trace)}, chunk)
  return write(chunk, ...args)
}`)
await writeFile(path.join(home, 'config.toml'), `
[mcp_servers.vhtest]
command = ${JSON.stringify(process.execPath)}
args = ${JSON.stringify(['--import', './tap.mjs', path.resolve('src/cli.mjs'), 'mcp'])}
cwd = ${JSON.stringify(home)}
env = { USERPROFILE = ${JSON.stringify(home)} }
`)
const app = spawn(exe, ['app-server', '--stdio'], {
  cwd: home, windowsHide: true, env: { ...process.env, CODEX_HOME: home }
})
const closed = once(app, 'close')
app.stderr.resume()
const lines = createInterface({ input: app.stdout })[Symbol.asyncIterator]()
let seq = 0
const send = msg => app.stdin.write(JSON.stringify(msg) + '\n')
async function request(method, params) {
  const id = ++seq
  send({ method, id, params })
  for (;;) {
    const { value, done } = await lines.next()
    if (done) throw Error('app-server exited')
    const msg = JSON.parse(value)
    if (msg.id !== id) continue
    if (msg.error) throw Error(msg.error.message)
    return msg.result
  }
}
const deadline = setTimeout(() => app.kill(), 60000)
try {
  await request('initialize', { clientInfo: { name: 'vh-test', version: '1' }, capabilities: { experimentalApi: true } })
  send({ method: 'initialized' })
  const { thread } = await request('thread/start', { ephemeral: true, cwd: home })
  const { data } = await request('mcpServerStatus/list', { threadId: thread.id, serverName: 'vhtest' })
  assert.equal(data.length, 1)
  const tools = Object.keys(data[0].tools).sort()
  console.log('stdio tools', tools.join(', '))
  assert.deepEqual(tools, ['vm_control', 'vm_exec', 'vm_pull', 'vm_push', 'vm_snapshot'])
  const result = await request('mcpServer/tool/call', {
    threadId: thread.id, server: 'vhtest', tool: 'vm_control', arguments: { action: 'status' }
  })
  assert.ok(!result.isError, result.content[0].text)
  assert.deepEqual(JSON.parse(result.content[0].text), [])
  const messages = (await readFile(trace, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))
  assert.ok(messages.some(m => m.result?.tools?.length === 5))
  assert.ok(messages.some(m => m.result?.content?.[0]?.text === '[]'))
  assert.ok(messages.every(m => m.jsonrpc === '2.0'))
  console.log('vm_control status => [] | JSON-RPC frames', messages.length, '| no stdout pollution')
} finally {
  app.stdin.end()
  deadline.refresh()
  const cleanup = setTimeout(() => app.kill(), 3000)
  await closed
  clearTimeout(cleanup)
  clearTimeout(deadline)
  await rm(home, { recursive: true, force: true, maxRetries: 10 })
}
