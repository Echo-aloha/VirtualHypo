import { setTimeout as sleep } from 'node:timers/promises'
import { config, home } from './config.mjs'
import { claim, locked } from './state.mjs'
import { reap } from './core.mjs'

if (process.argv[2] && process.argv[2].toLowerCase() !== home.toLowerCase()) throw Error('Timer profile mismatch')
let release = await claim(await config(), 'timer')
try {
  while (release) {
    const c = await config()
    const delay = await locked(c, async state => {
      const next = await reap(c, state)
      if (!next) { release(); release = null }
      return next
    }, 'timer')
    if (delay) await sleep(delay)
  }
} catch (e) {
  if (!e.details) throw e
  console.error(JSON.stringify({ code: e.code, message: e.message, details: e.details }))
  process.exitCode = 1
} finally { release?.() }
