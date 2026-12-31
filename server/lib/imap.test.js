import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makePool, isUsable, getPoolFor, createImapClient } from './imap.js'

test('IMAP preserves the configured TLS identity on implicit and upgraded connections', () => {
  for (const host of ['192.0.2.1', '2001:db8::1', 'mail.example.test']) {
    for (const implicit of [true, false]) {
      const client = createImapClient({
        email: 'identity@example.test', imapHost: host, imapPort: implicit ? 993 : 143,
        imapTls: implicit, imapPass: 'test'
      })
      const expected = host === 'mail.example.test' ? host : false
      assert.equal(client.options.tls?.servername ?? client.servername, expected)
      assert.equal(client.host, host)
      assert.equal(client.options.doSTARTTLS, implicit ? undefined : true)
      assert.notEqual(client.options.tls?.rejectUnauthorized, false)
    }
  }
})

function factory({ failFirst = 0 } = {}) {
  const made = []
  let failures = failFirst
  const make = () => {
    const c = {
      usable: false,
      authenticated: false,
      loggedOut: false,
      async connect() {
        if (failures > 0) { failures--; throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }
        c.usable = true
        c.authenticated = 'tester'
      },
      async logout() { c.loggedOut = true; c.usable = false }
    }
    made.push(c)
    return c
  }
  return { make, made }
}

const acct = { email: 'pool@example.test' }

test('isUsable follows ImapFlow\'s usable/authenticated flags', () => {
  assert.equal(isUsable(null), false)
  assert.equal(isUsable({ usable: false, authenticated: 'x' }), false)
  assert.equal(isUsable({ usable: true, authenticated: false }), false)
  assert.equal(isUsable({ usable: true, authenticated: 'x' }), true)
})

test('the pool reuses one IMAP connection for consecutive requests', async () => {
  const f = factory()
  const pool = makePool(acct, f.make)
  for (let i = 0; i < 5; i++) await pool.run(async (c) => c)
  assert.equal(f.made.length, 1, 'one connection, not one per request')
  assert.equal(f.made[0].loggedOut, false)
})

test('a connection that went away is replaced (and the old one logged out)', async () => {
  const f = factory()
  const pool = makePool(acct, f.make)
  await pool.run(async () => {})
  f.made[0].usable = false
  await pool.run(async () => {})
  assert.equal(f.made.length, 2)
  assert.equal(f.made[0].loggedOut, true)
})

test('after a failed connect the next request connects again', async () => {
  const f = factory({ failFirst: 1 })
  const pool = makePool(acct, f.make)
  await assert.rejects(pool.run(async () => {}, 1), /ECONNREFUSED/)
  const c = await pool.run(async (client) => client, 1)
  assert.equal(isUsable(c), true)
  assert.equal(f.made.length, 2)
})

function fakeClient() {
  const calls = []
  return { usable: true, authenticated: 'tester', calls, async noop() {}, logout() { calls.push('logout'); this.usable = false; return Promise.resolve() } }
}

test('the pool reuses its usable ImapFlow session instead of logging in again', async () => {
  const pool = getPoolFor({ email: 'reuse@example.test', imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapPass: 'x' })
  const c = fakeClient()
  pool.client = c
  const seen = []
  for (let i = 0; i < 3; i++) await pool.run(async (client) => { seen.push(client) })
  assert.deepEqual(seen, [c, c, c])
  assert.deepEqual(c.calls, [], 'the session stays open')
})

test('a refusal by the server is not retried with new logins', async () => {
  const pool = getPoolFor({ email: 'refusal@example.test', imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapPass: 'x' })
  const c = fakeClient()
  pool.client = c
  let attempts = 0
  await assert.rejects(pool.run(async () => {
    attempts++
    throw Object.assign(new Error('Mailbox does not exist'), { responseText: 'Mailbox does not exist' })
  }))
  assert.equal(attempts, 1)
})

test('a reused session with a selected mailbox is synced (NOOP) before each request', async () => {
  const f = factory()
  const pool = makePool(acct, f.make)
  await pool.run(async () => {})
  const c = f.made[0]
  const calls = []
  c.mailbox = { path: 'INBOX', exists: 0 }
  c.noop = async () => { calls.push('noop'); c.mailbox.exists++ }
  const exists = await pool.run(async (client) => { calls.push('fn'); return client.mailbox.exists }, 1)
  assert.deepEqual(calls, ['noop', 'fn'])
  assert.equal(exists, 1, 'the request sees mail that arrived since the last command')
})
