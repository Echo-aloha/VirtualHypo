import { z } from 'zod'
import { config } from './config.mjs'
import { invoke } from './core.mjs'
import { fail } from './process.mjs'

const text = z.string().min(1).refine(v => !v.includes('\0'))
const copy = z.strictObject({ vm: text, from: text, to: text })
export const schemas = {
  vm_control: z.strictObject({
    vm: text.optional(),
    action: z.enum(['status', 'start', 'stop', 'restart', 'keep_alive']),
    minutes: z.number().positive().max(1e10).optional()
  }),
  vm_exec: z.strictObject({
    vm: text, command: text, cwd: text.optional(),
    env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().refine(v => !v.includes('\0'))).optional(),
    timeout: z.number().positive().max(2147483).optional()
  }),
  vm_snapshot: z.strictObject({
    vm: text, action: z.enum(['list', 'create', 'restore', 'delete']), name: text.optional()
  }),
  vm_push: copy, vm_pull: copy,
  ssh: z.strictObject({ vm: text })
}

export async function call(tool, data) {
  const args = schemas[tool].parse(data)
  if (!args.vm && args.action !== 'status') fail('INPUT', 'vm required')
  if (args.action === 'keep_alive' && !args.minutes) fail('INPUT', 'minutes required')
  if (tool === 'vm_snapshot' && args.action !== 'list' && !args.name) fail('INPUT', 'name required')
  return invoke(await config(), tool, args)
}

export function errorInfo(e) {
  const info = { code: e.code ?? 'ERROR', message: e.message }
  if (e.details) info.details = e.details
  if (e.businessError) {
    // Raw process errors may contain host paths, credentials or command text.
    const { code = 'ERROR', message } = e.businessError
    const safe = {
      SSH_KEY: /^请核对独立 known_hosts 中的主机指纹。Host key verification failed\.\r?\n?$/.test(message)
        ? message : '请核对独立 known_hosts 中的主机指纹。',
      SSH_UNAVAILABLE: 'SSH readiness failed',
      SNAPSHOT_NAME: message,
      VM_STATE: message,
      VM_BUSY: 'VM busy',
      NOT_LEAF: 'Snapshot has children',
      PATH: 'Invalid transfer path',
      EXISTS: 'Transfer target exists',
      ARCHIVE: 'Invalid transfer archive',
      EIO: 'Input/output error',
      PROCESS: 'External process failed',
      TIMEOUT: 'External process timed out'
    }
    const summary = safe[code] ?? 'Operation failed'
    info.details.businessError = { code, message: summary, redacted: summary !== message }
  }
  return info
}
