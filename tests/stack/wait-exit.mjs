import { readFile } from 'node:fs/promises'
import { pause } from '../../server/lib/timers.js'

const pid = process.argv[2]
if (!/^[1-9]\d*$/.test(pid)) process.exit(2)
const deadline = AbortSignal.timeout(5000)
while (!deadline.aborted) {
  try {
    const status = await readFile(`/proc/${pid}/status`, 'utf8')
    if (/^State:\s+[ZX]/m.test(status)) process.exit(0)
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ESRCH') process.exit(0)
    throw error
  }
  await pause(40)
}
console.error(`Stack process ${pid} did not stop in time`)
process.exit(1)
