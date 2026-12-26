import { randomUUID } from 'node:crypto'
import { readFile, writeFile, appendFile } from 'node:fs/promises'
import { home } from './config.mjs'

export async function hyperv(vm, action, { id, name, expected } = {}) {
  const file = home + '/' + vm.os + '.json'
  await appendFile(home + '/calls', JSON.stringify({ vmId: vm.vmId, action, id, name, expected }) + '\n')
  let s
  try { s = JSON.parse(await readFile(file)) }
  catch (e) {
    if (e.code !== 'ENOENT') throw e
    s = { power: 'Off', snapshots: [] }
  }
  switch (action) {
    case 'list': return s.snapshots
    case 'status': return s
    case 'start':
      if (s.power !== expected) throw Error('Power state changed')
      s.boot = s.noIdentity ? null : randomUUID()
      s.power = 'Running'
      break
    case 'stop':
      if (expected && expected !== s.boot) throw Error('Boot changed')
      s.boot = null; s.power = 'Off'; break
    case 'create':
      s.snapshots.push({ id: randomUUID(), name, parentId: s.head, data: s.data })
      s.head = s.snapshots.at(-1).id
      break
    case 'delete': s.snapshots = s.snapshots.filter(s => s.id !== id); break
    case 'restore':
      if (s.power !== 'Off') throw Error('Still running')
      const snapshot = s.snapshots.find(s => s.id === id)
      s.data = snapshot.data
      s.power = snapshot.restorePower ?? 'Off'
      s.head = id
      break
    default: throw Error(action)
  }
  await writeFile(file, JSON.stringify(s))
  return s
}
