import fs from 'node:fs'
import { watch } from 'node:fs'
import { once } from 'node:events'

const [file, needle] = process.argv.slice(2)
if (!file || !needle) {
  console.error('usage: wait-log.mjs <file> <text>')
  process.exit(2)
}

const limitMs = Number(process.env.WAIT_LOG_MS) || 30_000
const deadline = AbortSignal.timeout(limitMs)
const found = () => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(needle)

const watcher = watch(file, { signal: deadline })
watcher.on('error', () => {})
try {
  while (!found()) await once(watcher, 'change', { signal: deadline })
  process.exit(0)
} catch {
  process.exit(found() ? 0 : 1)
}
