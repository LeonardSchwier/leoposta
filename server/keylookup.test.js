import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as openpgp from 'openpgp'
import { isPublicAddress, publicLookup, fetchPublic } from './lib/publicFetch.js'
import { zbase32, wkdUrls, keyFor, findKeyOnline } from './lib/keyLookup.js'

test('only public addresses count as public', () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.169.254', '100.100.0.1', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', 'nonsense']) {
    assert.equal(isPublicAddress(a), false, a)
  }
  for (const a of ['93.184.216.34', '2606:2800:220:1::1']) assert.equal(isPublicAddress(a), true, a)
})

test('a name that resolves to any local address is refused at connect time', async () => {
  const resolve = (_h, _o, cb) => cb(null, [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }])
  const err = await new Promise((done) => publicLookup(resolve)('a.example', {}, done))
  assert.equal(err.code, 'ENOTPUBLIC')
})

test('plain http, ports, credentials and address literals are not fetched', async () => {
  for (const url of ['http://a.example/', 'https://a.example:8443/', 'https://u:p@a.example/', 'https://127.0.0.1/', 'https://[::1]/']) {
    await assert.rejects(fetchPublic(url), /Only https/, url)
  }
})

test('the Web Key Directory address follows the standard example', () => {
  assert.equal(zbase32(Buffer.from('aec070645fe53ee3b3763059376134f058cc337247c978add178b6ccdfb0019f', 'hex').subarray(0, 0)), '')
  assert.ok(wkdUrls('Joe.Doe@example.org')[1].startsWith('https://example.org/.well-known/openpgpkey/hu/iy9q119eutrkn8s1mk4r39qejnbu3n5q?l=Joe.Doe'))
  assert.ok(wkdUrls('Joe.Doe@example.org')[0].startsWith('https://openpgpkey.example.org/.well-known/openpgpkey/example.org/hu/'))
  assert.deepEqual(wkdUrls('nonsense'), [])
})

test('only the asked address of a downloaded key is kept', async () => {
  const { publicKey } = await openpgp.generateKey({ userIDs: [{ email: 'bob@example.test' }, { email: 'ceo@other.example' }], format: 'armored' })
  const key = await keyFor('Bob@example.test', Buffer.from(publicKey))
  assert.deepEqual(key.users.map((u) => u.userID.email), ['bob@example.test'])
  assert.equal(await keyFor('eve@example.test', Buffer.from(publicKey)), null)
})

test('a busy server is not "no key", and the direct directory is only used without a subdomain', async () => {
  const asked = []
  const busy = await findKeyOnline('bob@example.test', { override: '', fetcher: async (url) => { asked.push(new URL(url).host); return { status: new URL(url).host === 'keys.openpgp.org' ? 429 : 404, body: Buffer.alloc(0) } } })
  assert.deepEqual([busy.unreachable, asked], [true, ['openpgpkey.example.test', 'keys.openpgp.org']])
  asked.length = 0
  await findKeyOnline('bob@example.test', { override: '', fetcher: async (url) => {
    asked.push(new URL(url).host)
    if (url.startsWith('https://openpgpkey.')) throw Object.assign(new Error('no such host'), { code: 'ENOTFOUND' })
    return { status: 404, body: Buffer.alloc(0) }
  } })
  assert.deepEqual(asked, ['openpgpkey.example.test', 'example.test', 'keys.openpgp.org'])
})

test('no answer at all is told apart from no key', async () => {
  const down = await findKeyOnline('bob@example.test', { override: '', fetcher: async () => { throw new Error('offline') } })
  assert.deepEqual([down.key, down.unreachable], [null, true])
  const none = await findKeyOnline('bob@example.test', { override: '', fetcher: async () => ({ status: 404, body: Buffer.alloc(0) }) })
  assert.deepEqual([none.key, none.unreachable], [null, false])
})
