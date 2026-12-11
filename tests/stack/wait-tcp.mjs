import net from 'node:net'
import { once } from 'node:events'
import { pause } from '../../server/lib/timers.js'

const [host, portArg] = process.argv.slice(2)
const port = Number(portArg)
if (!host || !Number.isInteger(port)) {
  console.error('usage: wait-tcp.mjs <host> <port>')
  process.exit(2)
}

const limitMs = Number(process.env.WAIT_TCP_MS) || 30_000
const deadline = AbortSignal.timeout(limitMs)

async function accepts() {
  const socket = net.connect({ host, port })
  try {
    await once(socket, 'connect', { signal: deadline })
    return true
  } catch {
    return false
  } finally {
    socket.destroy()
  }
}

while (!deadline.aborted) {
  if (await accepts()) process.exit(0)
  await pause(200)
}
process.exit(1)
