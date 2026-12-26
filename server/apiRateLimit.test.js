import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import express from 'express'

const TOKEN = 'apirate-token-0123456789abcdef'
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-apirate-'))

const { apiRateLimit } = await import('./lib/apiRateLimit.js')
const { requireToken } = await import('./lib/auth.js')
const { createApp } = await import('./index.js')

const good = { 'x-leoposta-token': TOKEN }
const bad = { 'x-leoposta-token': 'wrong' }

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }))
  })
}

function smallApp(limits) {
  const app = express()
  app.set('trust proxy', true)
  app.use('/api', apiRateLimit(TOKEN, limits))
  app.use('/api', requireToken(TOKEN))
  app.get('/api/ping', (req, res) => res.json({ ok: true }))
  app.get('/api/idle', (req, res) => res.json({ ok: true }))
  app.get('/api/offline/status', (req, res) => res.json({ ok: true }))
  app.get('/api/new-mail/stream', (req, res) => res.json({ ok: true }))
  return app
}

let small, real
before(async () => {
  small = await listen(smallApp({ windowMs: 60_000, authLimit: 5, badTokenLimit: 3 }))
  real = await listen(createApp())
})
after(() => { small.server.close(); real.server.close() })

test('authenticated calls over the limit get 429 with Retry-After and a readable JSON error', async () => {
  const codes = []
  let last
  for (let i = 0; i < 7; i++) {
    last = await fetch(`${small.base}/api/ping`, { headers: good })
    codes.push(last.status)
  }
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429, 429])
  assert.ok(Number(last.headers.get('retry-after')) > 0)
  const body = await last.json()
  assert.match(body.error, /^Too many requests\. Wait \d+ seconds and try again\.$/)
})

test('x-forwarded-for does not pick the bucket (keyed on the socket address)', async () => {
  const r = await fetch(`${small.base}/api/ping`, { headers: { ...good, 'x-forwarded-for': '203.0.113.9' } })
  assert.equal(r.status, 429)
})

test('the status stream and /api/idle are never counted or throttled', async () => {
  for (let i = 0; i < 20; i++) {
    const a = await fetch(`${small.base}/api/idle`, { headers: good })
    const b = await fetch(`${small.base}/api/offline/status`, { headers: good })
    assert.equal(a.status, 200)
    assert.equal(b.status, 200)
  }
})

test('a wrong token is limited tightly on its own bucket, valid ones are not affected', async () => {
  const fresh = await listen(smallApp({ windowMs: 60_000, authLimit: 50, badTokenLimit: 3 }))
  try {
    const codes = []
    for (let i = 0; i < 5; i++) {
      const r = await fetch(`${fresh.base}/api/ping`, { headers: i % 2 ? bad : {} })
      codes.push(r.status)
      if (r.status === 429) assert.ok(Number(r.headers.get('retry-after')) > 0)
    }
    assert.deepEqual(codes, [401, 401, 401, 429, 429])
    const ok = await fetch(`${fresh.base}/api/ping`, { headers: good })
    assert.equal(ok.status, 200)
  } finally {
    fresh.server.close()
  }
})

test('real app: bursts of bad tokens get 429, the right token still works, health is open', async () => {
  const codes = []
  for (let i = 0; i < 25; i++) {
    const r = await fetch(`${real.base}/api/status`, { headers: bad })
    codes.push(r.status)
    await r.body?.cancel()
  }
  assert.equal(codes.filter((c) => c === 401).length, 20)
  assert.equal(codes.filter((c) => c === 429).length, 5)
  const ok = await fetch(`${real.base}/api/status`, { headers: good })
  assert.equal(ok.status, 200)
  const health = await fetch(`${real.base}/api/health`)
  assert.equal(health.status, 200)
})

test('the new-mail stream takes the token from the query like /api/idle does, and is not throttled', async () => {
  for (let i = 0; i < 20; i++) assert.equal((await fetch(`${small.base}/api/new-mail/stream?token=${TOKEN}`)).status, 200)
  assert.equal((await fetch(`${small.base}/api/ping?token=${TOKEN}`)).status, 401)
})
