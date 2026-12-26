import path from 'node:path'
import { homedir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { fail } from './process.mjs'

export const home = path.join(homedir(), '.virtualhypo-next')
const schema = z.strictObject({
  idleShutdownMinutes: z.number().nonnegative().default(15),
  sshKey: z.string().refine(path.isAbsolute, 'Expected absolute key path'),
  vms: z.record(z.string().min(1), z.strictObject({
    vmId: z.guid().toLowerCase(), os: z.enum(['linux', 'windows']),
    host: z.string().regex(/^[a-zA-Z0-9:][a-zA-Z0-9._:-]*$/),
    user: z.string().min(1).regex(/^[^\0\r\n]+$/),
    port: z.int().min(1).max(65535).default(22)
  }))
})

export async function config() {
  const raw = await readFile(path.join(home, 'config.json'), 'utf8')
  const c = schema.parse(JSON.parse(raw.replace(/^\uFEFF/, '')))
  const ids = Object.values(c.vms).map(v => v.vmId)
  if (new Set(ids).size !== ids.length) fail('CONFIG', 'Duplicate VM ID')
  return { ...c, home }
}
