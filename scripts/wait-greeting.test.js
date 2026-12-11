import { test } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

function run(kind, port, env = {}) {
  const child = spawn('node', ['tests/stack/wait-greeting.mjs', kind, String(port)], { env: { ...process.env, ...env } })
  return once(child, 'close').then(([code]) => code)
}

async function listen(handler) {
  const server = net.createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}

test('it succeeds as soon as the server greets like IMAP', async () => {
  const server = await listen((c) => c.write('* OK ready\r\n'))
  assert.equal(await run('imap', server.address().port), 0)
  server.close()
})

test('a connection that is closed without a greeting is retried until the server greets', async () => {
  let seen = 0
  const server = await listen((c) => { if (++seen < 3) c.end(); else c.write('* OK ready\r\n') })
  assert.equal(await run('imap', server.address().port), 0)
  assert.ok(seen >= 3)
  server.close()
})

test('a connection that is reset is retried as well', async () => {
  let seen = 0
  const server = await listen((c) => { if (++seen < 2) c.resetAndDestroy(); else c.write('* OK ready\r\n') })
  assert.equal(await run('imap', server.address().port), 0)
  server.close()
})

test('it waits for an HTTP status line in http mode', async () => {
  const server = await listen((c) => c.once('data', () => c.end('HTTP/1.1 302 Found\r\n\r\n')))
  assert.equal(await run('http', server.address().port), 0)
  server.close()
})

test('it fails when nothing answers within the deadline, and on a wrong call', async () => {
  const closed = await listen(() => {})
  const port = closed.address().port
  closed.close()
  await once(closed, 'close')
  assert.equal(await run('imap', port, { WAIT_GREETING_MS: '800' }), 1)
  assert.equal(await run('nope', port), 2)
})
