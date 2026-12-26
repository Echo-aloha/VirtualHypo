import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { readFile, writeFile } from 'node:fs/promises'
import { fixture, unix } from './fixture.mjs'

test('SDK stdio client lists and calls exactly five tools (fake VM and SSH)', async t => {
  const { cli, home } = await fixture(t)
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp'], stderr: 'pipe' })
  const client = new Client({ name: 'sdk-test', version: '1' })
  const errors = []
  client.onerror = err => errors.push(err.message)
  transport.stderr.on('data', data => errors.push(data.toString()))
  t.after(() => client.close())
  await client.connect(transport)
  const names = (await client.listTools()).tools.map(t => t.name).sort()
  assert.deepEqual(names, ['vm_control', 'vm_exec', 'vm_pull', 'vm_push', 'vm_snapshot'])
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: { vm: 'linux', ...args } })
    assert.ok(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  assert.equal((await call('vm_control', { action: 'status' }))[0].power, 'Off')
  const from = home + '/输入 x', to = unix(home) + '/guestFile'
  await writeFile(from, Buffer.from([0, 255, 10, 128]))
  await call('vm_push', { from, to })
  assert.equal((await call('vm_exec', { command: `cat '${to}' > '${to}.bin'` })).exitCode, 0)
  await call('vm_pull', { from: to + '.bin', to: from + '.out' })
  assert.deepEqual(await readFile(from + '.out'), await readFile(from))
  assert.deepEqual(await call('vm_snapshot', { action: 'list' }), [])
  const error = await client.callTool({ name: 'vm_control', arguments: { action: 'stop' } })
  assert.ok(error.isError)
  assert.deepEqual(errors, [])
})
