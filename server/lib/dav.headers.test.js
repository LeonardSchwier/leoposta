import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { davRequest } from './dav.js'

async function withServer(status, fn) {
  const seen = []
  const server = http.createServer((req, res) => { seen.push(req.headers); res.statusCode = status; res.end('x') })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try { return await fn(server.address().port, seen) } finally { server.close() }
}

test('extra headers such as If-Match are sent with the request', async () => {
  await withServer(204, async (port, seen) => {
    const acct = { davUrl: `http://127.0.0.1:${port}/dav/`, davUser: 'u', davPass: 'p' }
    await davRequest('PUT', '/dav/a.ics', 'BEGIN:VCALENDAR', 'text/calendar', acct, undefined, { 'If-Match': '"e1"' })
    assert.equal(seen[0]['if-match'], '"e1"')
    await davRequest('PUT', '/dav/b.ics', 'x', 'text/calendar', acct, undefined, { 'If-None-Match': '*' })
    assert.equal(seen[1]['if-none-match'], '*')
    await davRequest('PUT', '/dav/c.ics', 'x', 'text/calendar', acct)
    assert.equal(seen[2]['if-match'], undefined)
  })
})

test('a refused precondition is an error that carries the status', async () => {
  await withServer(412, async (port) => {
    const acct = { davUrl: `http://127.0.0.1:${port}/dav/`, davUser: 'u', davPass: 'p' }
    await assert.rejects(davRequest('PUT', '/dav/a.ics', 'x', 'text/calendar', acct, undefined, { 'If-Match': '"old"' }), (e) => e.davStatus === 412)
  })
})
