import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'grammar-test-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-grammar-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR

const { createApp } = await import('./index.js')

let app
let base
let fake
let fakePort
let seen = []
let mode = 'ok'
let elsewhere
let elsewherePort
let elsewhereHits = 0
const headers = { 'x-leoposta-token': TOKEN, 'content-type': 'application/json' }
const prefs = (body) => fetch(`${base}/api/preferences`, { method: 'PUT', headers, body: JSON.stringify(body) })
const check = (body) => fetch(`${base}/api/grammar/check`, { method: 'POST', headers, body: JSON.stringify(body) })

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler)
    s.listen(0, '127.0.0.1', () => resolve(s))
  })
}
const close = (s) => new Promise((resolve) => { s.closeAllConnections?.(); s.close(resolve) })

before(async () => {
  app = await new Promise((resolve) => { const s = createApp().listen(0, '127.0.0.1', () => resolve(s)) })
  base = `http://127.0.0.1:${app.address().port}`
  elsewhere = await listen((req, res) => { elsewhereHits++; res.end('{"matches":[]}') })
  elsewherePort = elsewhere.address().port
  fake = await listen((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      seen.push({ url: req.url, method: req.method, headers: req.headers, form: Object.fromEntries(new URLSearchParams(raw)) })
      if (mode === 'redirect') { res.writeHead(302, { location: `http://127.0.0.1:${elsewherePort}/v2/check` }); return res.end() }
      if (mode === 'error') { res.writeHead(500); return res.end('boom') }
      if (mode === 'junk') return res.end('<html>')
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ matches: [{ offset: 3, length: 2, message: 'Use "goes".', replacements: [{ value: 'goes' }], rule: { id: 'AGREE' } }] }))
    })
  })
  fakePort = fake.address().port
})
after(async () => {
  await close(app)
  await close(fake)
  await close(elsewhere)
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

test('the switch is off by default and the check refuses while it is off, without calling any server', async () => {
  const p = await (await fetch(`${base}/api/preferences`, { headers })).json()
  assert.equal(p.grammarCheck, false)
  assert.equal(p.grammarPort, 8081)
  const res = await check({ text: 'He go home' })
  assert.equal(res.status, 409)
  assert.match((await res.json()).error, /switched off/)
  assert.equal(seen.length, 0)
})

test('preferences accept a boolean switch and an integer port only', async () => {
  for (const bad of [{ grammarCheck: 'yes' }, { grammarPort: '8081' }, { grammarPort: '127.0.0.1@evil.example' }, { grammarPort: 80 }, { grammarPort: 70000 }, { grammarPort: 8081.5 }, { grammarPort: null }]) {
    assert.equal((await prefs(bad)).status, 400, JSON.stringify(bad))
  }
  const ok = await prefs({ grammarCheck: true, grammarPort: fakePort })
  assert.equal(ok.status, 200)
  const p = await ok.json()
  assert.equal(p.grammarCheck, true)
  assert.equal(p.grammarPort, fakePort)
})

test('with the switch on, the text goes to 127.0.0.1 only and the matches come back', async () => {
  seen = []
  mode = 'ok'
  const res = await check({ text: 'He go home', lang: 'en', secret: 'must not be forwarded' })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { matches: [{ offset: 3, length: 2, message: 'Use "goes".', replacements: ['goes'], rule: 'AGREE' }] })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].method, 'POST')
  assert.equal(seen[0].url, '/v2/check')
  assert.deepEqual(seen[0].form, { text: 'He go home', language: 'en-US' })
  assert.equal(seen[0].headers['x-leoposta-token'], undefined)
  assert.equal(seen[0].headers.authorization, undefined)
  assert.equal(seen[0].headers.cookie, undefined)
})

test('bad input: no text, a non-string, or too much text', async () => {
  seen = []
  assert.equal((await check({})).status, 400)
  assert.equal((await check({ text: 5 })).status, 400)
  const big = await check({ text: 'a'.repeat(20001) })
  assert.equal(big.status, 413)
  assert.equal(seen.length, 0)
  assert.equal((await check({ text: 'a'.repeat(20000) })).status, 200)
})

test('a server that answers with an error or junk gives a readable 502', async () => {
  for (const m of ['error', 'junk']) {
    mode = m
    const res = await check({ text: 'He go home' })
    assert.equal(res.status, 502, m)
    assert.match((await res.json()).error, /LanguageTool on 127\.0\.0\.1:/)
  }
})

test('a redirect is never followed to another address', async () => {
  mode = 'redirect'
  elsewhereHits = 0
  const res = await check({ text: 'He go home' })
  assert.equal(res.status, 503)
  assert.equal(elsewhereHits, 0)
})

test('with no server running the answer says so', async () => {
  const idle = await listen(() => {})
  const freePort = idle.address().port
  await close(idle)
  assert.equal((await prefs({ grammarPort: freePort })).status, 200)
  const res = await check({ text: 'He go home' })
  assert.equal(res.status, 503)
  assert.equal((await res.json()).error, `No LanguageTool server is running on 127.0.0.1:${freePort}`)
})
