#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { call, errorInfo } from './api.mjs'
import { fail } from './process.mjs'

function parse([action, vm, ...rest]) {
  const [first, second] = rest
  if (action === 'exec') {
    const { values } = parseArgs({ args: rest.slice(1), options: {
      cwd: { type: 'string' }, env: { type: 'string' }, timeout: { type: 'string' }
    } })
    return ['vm_exec', { vm, command: first, cwd: values.cwd,
      env: values.env === undefined ? undefined : JSON.parse(values.env),
      timeout: values.timeout === undefined ? undefined : Number(values.timeout) }]
  }
  if (rest.length > (['push', 'pull', 'snap'].includes(action) ? 2 : action === 'keep_alive' ? 1 : 0))
    fail('INPUT', 'Unexpected arguments')
  if (action === 'push' || action === 'pull') return [`vm_${action}`, { vm, from: first, to: second }]
  if (action === 'snap') return ['vm_snapshot', { vm, action: first, name: second }]
  if (action === 'ssh') return ['ssh', { vm }]
  return ['vm_control', { action, vm, minutes: first === undefined ? undefined : Number(first) }]
}

try {
  const argv = process.argv.slice(2)
  if (argv[0] === 'mcp' && argv.length === 1) await import('./mcp.mjs')
  else {
    const [tool, args] = parse(argv)
    const result = await call(tool, args)
    if (tool === 'ssh') {
      if (result.warning) console.error(result.warning)
      process.exitCode = result.exitCode ?? 1
    }
    else console.log(JSON.stringify(result))
  }
} catch (error) {
  console.error(JSON.stringify(errorInfo(error)))
  process.exitCode = 1
}
