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

const deadline = AbortSignal.timeout(30_000)

async function firstBytes() {
  const socket = net.connect({ host: '127.0.0.1', port })
  try {
    await once(socket, 'connect', { signal: deadline })
    if (spec.send) socket.write(spec.send)
    const [chunk] = await once(socket, 'data', { signal: deadline })
    return String(chunk)
  } finally {
    socket.destroy()
  }
}

while (!deadline.aborted) {
  const answered = await firstBytes().then((text) => text.startsWith(spec.expect), () => false)
  if (answered) process.exit(0)
  await pause(300)
}
console.error(`error: nothing answered like ${kind} on 127.0.0.1:${port} within 30 s`)
process.exit(1)
