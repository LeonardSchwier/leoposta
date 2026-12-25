import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'session-test-token-0123456789'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-session-'))
Object.assign(process.env, { LEOPOSTA_TOKEN: TOKEN, LEOPOSTA_DATA_DIR: dir, ALLOWED_ORIGINS: 'http://127.0.0.1,https://mail.example.test' })

let server
let base
before(async () => {
  const { createApp } = await import('./index.js')
  server = createApp().listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true }) })

const signIn = (headers = {}) => fetch(`${base}/api/session`, { method: 'POST', headers: { 'x-leoposta-token': TOKEN, ...headers } })
const status = async (path, headers) => (await fetch(`${base}${path}`, { headers })).status

test('the right token opens a session in a cookie that scripts cannot read and that is not the token', async () => {
  const res = await signIn()
  assert.equal(res.status, 200)
  const cookie = res.headers.get('set-cookie')
  assert.match(cookie, /^leoposta_[0-9a-f]{12}=[0-9a-f]{64}; Max-Age=31536000; Path=\/api; .*HttpOnly; SameSite=Strict$/)
  assert.doesNotMatch(cookie, /Secure/)
  assert.ok(!cookie.includes(TOKEN))
  assert.match((await signIn({ origin: 'https://mail.example.test' })).headers.get('set-cookie'), /; Secure/)
})

test('a wrong token opens no session', async () => {
  const res = await signIn({ 'x-leoposta-token': 'wrong' })
  assert.equal(res.status, 401)
  assert.equal(res.headers.get('set-cookie'), null)
})

test('the cookie works for the own page only, not for a page on another port or site', async () => {
  const cookie = (await signIn()).headers.get('set-cookie').split(';')[0]
  assert.equal(await status('/api/account', { cookie, 'sec-fetch-site': 'same-origin' }), 200)
  assert.equal(await status('/api/account', { cookie: `other=1; ${cookie}`, 'x-leoposta-client': '1' }), 200)
  for (const site of ['same-site', 'cross-site', 'none']) {
    assert.equal(await status('/api/account', { cookie, 'sec-fetch-site': site, 'x-leoposta-client': '1' }), 401, site)
  }
  assert.equal(await status('/api/account', { cookie }), 401)
  assert.equal(await status('/api/account', { cookie: cookie.slice(0, -1), 'x-leoposta-client': '1' }), 401)
  assert.equal(await status('/api/account', { cookie, 'x-leoposta-client': '1', 'x-leoposta-token': 'wrong' }), 401)
})
