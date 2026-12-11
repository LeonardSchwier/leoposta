import net from 'node:net'
import { once } from 'node:events'
import { pause } from '../../server/lib/timers.js'

const [kind, portArg] = process.argv.slice(2)
const port = Number(portArg)
const SPEC = {
  imap: { expect: '* OK', send: '' },
  http: { expect: 'HTTP/', send: 'GET / HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n' },
}
const spec = SPEC[kind]
if (!spec || !Number.isInteger(port)) {
  console.error('usage: wait-greeting.mjs imap|http <port>')
  process.exit(2)
}

const limitMs = Number(process.env.WAIT_GREETING_MS) || 30_000
const deadline = AbortSignal.timeout(limitMs)

async function firstBytes() {
  const socket = net.connect({ host: '127.0.0.1', port })
  try {
    await once(socket, 'connect', { signal: deadline })
    if (spec.send) socket.write(spec.send)
    return await Promise.race([
      once(socket, 'data', { signal: deadline }).then(([chunk]) => String(chunk)),
      once(socket, 'close', { signal: deadline }).then(() => ''),
    ])
  } finally {
    socket.destroy()
  }
}

while (!deadline.aborted) {
  const answered = await firstBytes().then((text) => text.startsWith(spec.expect), () => false)
  if (answered) process.exit(0)
  await pause(300)
}
console.error(`error: nothing answered like ${kind} on 127.0.0.1:${port} within ${Math.round(limitMs / 1000)} s`)
process.exit(1)
