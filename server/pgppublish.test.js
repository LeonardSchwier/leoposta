import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import * as openpgp from 'openpgp'

const TOKEN = 'pgp-publish-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-pgppub-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR

const asked = []
let answer = null
const keyServer = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', async () => {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    asked.push({ method: req.method, url: req.url, body })
    const [status, data] = await answer(req.url, body)
    res.writeHead(status, { 'content-type': 'application/json' }).end(typeof data === 'string' ? data : JSON.stringify(data))
  })
})
await new Promise((resolve) => keyServer.listen(0, '127.0.0.1', resolve))
process.env.LEOPOSTA_KEY_LOOKUP_URL = `http://127.0.0.1:${keyServer.address().port}`

const { createApp } = await import('./index.js')

const H = { 'x-leoposta-token': TOKEN, 'content-type': 'application/json', 'x-account': 'erika@example.test' }
const PASS = 'lange Passphrase'
const NEW_PASS = 'neue Passphrase'
let server, base, fp
const logged = []
const originals = {}
const api = (p, init = {}) => fetch(`${base}/api${p}`, { headers: H, ...init })
const post = (p, body) => api(p, { method: 'POST', body: JSON.stringify(body) })
const status = async () => (await api('/pgp/status')).json()

const vks = async (url, body) => {
  if (url === '/upload') {
    const key = await openpgp.readKey({ armoredKey: body.keytext })
    return [200, { key_fpr: key.getFingerprint().toUpperCase(), token: 'tok-123', status: { 'erika@example.test': 'unpublished', 'other@example.test': 'published' } }]
  }
  return [200, { key_fpr: fp, token: body.token, status: { 'erika@example.test': 'pending' } }]
}

before(async () => {
  for (const name of ['log', 'warn', 'error']) {
    originals[name] = console[name]
    console[name] = (...args) => logged.push(args.map(String).join(' '))
  }
  await new Promise((resolve) => { server = createApp().listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${server.address().port}`
  const account = { email: 'erika@example.test', name: 'Erika Muster', imapHost: '127.0.0.1', smtpHost: '127.0.0.1', imapPass: 'x', smtpPass: 'x' }
  assert.equal((await post('/accounts', account)).status, 200)
  const made = await (await post('/pgp/generate', { passphrase: PASS })).json()
  fp = made.state.fingerprint
  answer = vks
})

after(async () => {
  Object.assign(console, originals)
  await new Promise((r) => server.close(r))
  await new Promise((r) => keyServer.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

test('nothing is uploaded without an explicit confirmation', async () => {
  for (const body of [{}, { confirm: 'yes' }, { confirm: false }]) assert.equal((await post(`/pgp/keys/${fp}/publish`, body)).status, 400)
  assert.equal((await post(`/pgp/keys/${fp}/publish/verify`, { token: 'tok-123', addresses: ['erika@example.test'] })).status, 400)
  assert.equal((await post(`/pgp/keys/${'0'.repeat(40)}/publish`, { confirm: true })).status, 404)
  assert.equal(asked.length, 0)
})

test('only the public key is uploaded and only the key\'s addresses are answered', async () => {
  const res = await post(`/pgp/keys/${fp}/publish`, { confirm: true })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { token: 'tok-123', status: { 'erika@example.test': 'unpublished' } })
  const sent = asked.at(-1)
  assert.deepEqual([sent.method, sent.url, Object.keys(sent.body)], ['POST', '/upload', ['keytext']])
  assert.match(sent.body.keytext, /PUBLIC KEY BLOCK/)
  assert.doesNotMatch(sent.body.keytext, /PRIVATE/)
  assert.equal((await openpgp.readKey({ armoredKey: sent.body.keytext })).isPrivate(), false)
})

test('a confirmation mail is asked only for an address of the key', async () => {
  const count = asked.length
  for (const addresses of [[], ['other@example.test'], 'erika@example.test']) {
    assert.equal((await post(`/pgp/keys/${fp}/publish/verify`, { confirm: true, token: 'tok-123', addresses })).status, 400)
  }
  assert.equal((await post(`/pgp/keys/${fp}/publish/verify`, { confirm: true, token: 'a b', addresses: ['erika@example.test'] })).status, 400)
  assert.equal(asked.length, count)
  const res = await post(`/pgp/keys/${fp}/publish/verify`, { confirm: true, token: 'tok-123', addresses: ['erika@example.test'] })
  assert.deepEqual(await res.json(), { status: { 'erika@example.test': 'pending' } })
  assert.deepEqual([asked.at(-1).url, asked.at(-1).body], ['/request-verify', { token: 'tok-123', addresses: ['erika@example.test'] }])
})

test('a refusing, wrong or oversized answer is a plain error without server text', async () => {
  for (const bad of [[400, { error: 'SERVER TEXT' }], [200, 'SERVER TEXT'], [200, { key_fpr: '0'.repeat(40), token: 't', status: {} }], [200, `"${'x'.repeat(300_000)}"`]]) {
    answer = async () => bad
    const res = await post(`/pgp/keys/${fp}/publish`, { confirm: true })
    assert.equal(res.status, 502)
    assert.doesNotMatch(await res.text(), /SERVER TEXT/)
  }
  answer = vks
})

test('the Web Key Directory files carry the standard paths and only that address', async () => {
  const { entries } = await (await api(`/pgp/keys/${fp}/wkd`)).json()
  assert.equal(entries.length, 1)
  const [e] = entries
  assert.equal(e.address, 'erika@example.test')
  assert.match(e.name, /^[a-z0-9]{32}$/)
  assert.equal(e.advanced, `https://openpgpkey.example.test/.well-known/openpgpkey/example.test/hu/${e.name}`)
  assert.equal(e.direct, `https://example.test/.well-known/openpgpkey/hu/${e.name}`)
  assert.equal(e.advancedPolicy, 'https://openpgpkey.example.test/.well-known/openpgpkey/example.test/policy')
  assert.equal(e.directPolicy, 'https://example.test/.well-known/openpgpkey/policy')
  const res = await api(`/pgp/keys/${fp}/wkd/key?address=erika%40example.test`)
  const key = await openpgp.readKey({ binaryKey: new Uint8Array(await res.arrayBuffer()) })
  assert.equal(key.isPrivate(), false)
  assert.equal(key.getFingerprint().toUpperCase(), fp)
  assert.deepEqual(key.users.map((u) => u.userID.email), ['erika@example.test'])
  assert.equal((await api(`/pgp/keys/${fp}/wkd/key?address=other%40example.test`)).status, 404)
})

test('a recovery file needs the passphrase, opens only with the phrase and restores the key', async () => {
  assert.equal((await post(`/pgp/keys/${fp}/recovery`, { passphrase: 'falsche Passphrase' })).status, 400)
  const res = await post(`/pgp/keys/${fp}/recovery`, { passphrase: PASS })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const { phrase, file } = await res.json()
  assert.match(phrase, /^([ybndrfg8ejkmcpqxot1uwisza345h769]{4}-){7}[ybndrfg8ejkmcpqxot1uwisza345h769]{4}$/)
  assert.match(file, /BEGIN PGP MESSAGE/)
  assert.doesNotMatch(file, /PRIVATE/)
  const second = await (await post(`/pgp/keys/${fp}/recovery`, { passphrase: PASS })).json()
  assert.notEqual(second.phrase, phrase)

  const opened = await openpgp.decrypt({ message: await openpgp.readMessage({ armoredMessage: file }), passwords: [phrase] })
  assert.equal((await openpgp.readPrivateKey({ armoredKey: opened.data })).getFingerprint().toUpperCase(), fp)

  const bad = await post('/pgp/restore', { file, phrase: second.phrase, passphrase: NEW_PASS })
  assert.equal(bad.status, 400)
  assert.equal((await post('/pgp/restore', { file, phrase, passphrase: 'short' })).status, 400)
  assert.equal((await post('/pgp/restore', { file: 'nonsense', phrase, passphrase: NEW_PASS })).status, 400)

  const stored = () => fs.readdirSync(path.join(DATA_DIR, 'pgp-keys')).map((n) => fs.readFileSync(path.join(DATA_DIR, 'pgp-keys', n), 'utf8')).join('')
  const beforeText = stored()
  for (const replace of [undefined, 'true']) {
    const asks = await (await post('/pgp/restore', { file, phrase, passphrase: NEW_PASS, replace })).json()
    assert.deepEqual(asks, { restored: false, exists: fp })
  }
  assert.equal(stored(), beforeText)

  assert.equal((await api('/pgp', { method: 'DELETE' })).status, 200)
  const typed = ` ${phrase.toUpperCase().replaceAll('-', ' ')} `
  const done = await (await post('/pgp/restore', { file, phrase: typed, passphrase: NEW_PASS })).json()
  assert.equal(done.restored, true)
  assert.equal(done.state.fingerprint, fp)
  assert.equal(done.state.hasPassphrase, true)
  const exported = await (await api(`/pgp/keys/${fp}/export?part=private`)).text()
  const key = await openpgp.readPrivateKey({ armoredKey: exported })
  assert.equal(key.isDecrypted(), false)
  await openpgp.decryptKey({ privateKey: key, passphrase: NEW_PASS })

  const again = await (await post('/pgp/restore', { file, phrase, passphrase: PASS, replace: true })).json()
  assert.equal(again.restored, true)
  assert.equal(again.state.keys.length, 1)

  const files = fs.readdirSync(DATA_DIR, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => fs.readFileSync(path.join(f.parentPath, f.name), 'utf8')).join('\n')
  for (const secret of [phrase, second.phrase, PASS, NEW_PASS]) {
    assert.equal(files.includes(secret), false)
    assert.equal(logged.join('\n').includes(secret), false)
  }
  assert.equal(logged.join('\n').includes('PRIVATE KEY BLOCK'), false)
})

test('wrong passphrases for a recovery file are limited', async () => {
  let last = 0
  for (let i = 0; i < 6; i++) last = (await post(`/pgp/keys/${fp}/recovery`, { passphrase: 'falsche Passphrase' })).status
  assert.equal(last, 429)
})

test('without the test override only keys.openpgp.org is asked, and no redirect is followed', async () => {
  const { uploadPublicKey, requestVerification } = await import('./lib/keyPublish.js')
  const key = (await openpgp.generateKey({ userIDs: [{ email: 'erika@example.test' }], format: 'object' })).privateKey
  const urls = []
  const fetcher = async (url, options) => {
    urls.push([url, options.method, options.redirects])
    return { status: 200, body: Buffer.from(JSON.stringify({ key_fpr: key.getFingerprint(), token: 't', status: {} })) }
  }
  await uploadPublicKey(key, { override: '', fetcher })
  await requestVerification(key, { token: 't', addresses: ['erika@example.test'] }, { override: '', fetcher })
  assert.deepEqual(urls, [
    ['https://keys.openpgp.org/vks/v1/upload', 'POST', 0],
    ['https://keys.openpgp.org/vks/v1/request-verify', 'POST', 0]
  ])
})

async function keyWithNames(count) {
  const userIDs = [{ email: 'erika@example.test' }, ...Array.from({ length: count }, (_, i) => ({ name: `${i} ${'x'.repeat(4000)}` }))]
  return (await openpgp.generateKey({ userIDs, passphrase: PASS, format: 'armored' })).privateKey
}

test('every recovery file that is made is accepted by restore', async () => {
  const { savePgp } = await import('./lib/pgp.js')
  const { createRecovery, restoreRecovery } = await import('./lib/keyRecovery.js')
  const { state } = await import('./lib/state.js')
  const acct = state.accounts[0]
  for (const names of [40, 220]) {
    await api('/pgp', { method: 'DELETE' })
    const { fingerprint } = await savePgp(acct, { privateAsc: await keyWithNames(names), passphrase: PASS })
    const made = await createRecovery(acct, fingerprint, PASS).catch((err) => err)
    if (names === 220) {
      assert.equal(made.status, 409)
      assert.match(made.message, /too large/)
      continue
    }
    assert.ok(made.file.length > 100_000)
    const asks = await (await post('/pgp/restore', { file: made.file, phrase: made.phrase, passphrase: NEW_PASS })).json()
    assert.deepEqual(asks, { restored: false, exists: fingerprint })
    assert.equal((await restoreRecovery(acct, { file: made.file, phrase: made.phrase, passphrase: NEW_PASS, replace: true })).restored, true)
  }
})

test('restore opens only the kind of message the app writes', async () => {
  const phrase = 'ybnd-rfg8-ejkm-cpqx-ot1u-wisz-a345-h769'
  const { privateKey } = await openpgp.generateKey({ userIDs: [{ email: 'erika@example.test' }], format: 'armored' })
  const message = await openpgp.createMessage({ text: privateKey })
  const others = [
    { passwords: [phrase], config: { s2kType: openpgp.enums.s2k.argon2 } },
    { passwords: [phrase, 'second password'] },
    { passwords: [phrase], config: { aeadProtect: true } }
  ]
  for (const options of others) {
    const file = await openpgp.encrypt({ message, ...options })
    const res = await post('/pgp/restore', { file, phrase, passphrase: NEW_PASS })
    assert.equal(res.status, 400)
    assert.deepEqual(await res.json(), { error: 'This is not a recovery file' })
  }
})
