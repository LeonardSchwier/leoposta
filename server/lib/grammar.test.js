import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validGrammarPort, grammarEndpoint, grammarRequest, mapGrammarAnswer, checkGrammar, GrammarError } from './grammar.js'

test('only integer ports from 1024 to 65535 are valid; every host-like value is refused', () => {
  for (const v of [8081, 1024, 65535]) assert.equal(validGrammarPort(v), true)
  const bad = [0, 80, 1023, 65536, -1, 8081.5, NaN, Infinity, null, undefined, true, [], {},
    '8081', '127.0.0.1', '127.0.0.1@evil.example', '8081@evil.example', 'localhost', 'localhost:8081',
    '[::1]', '::1', '[::1]:8081', 'evil.example', '127.0.0.1:8081/../x', '0x7f000001']
  for (const v of bad) assert.equal(validGrammarPort(v), false, String(v))
})

test('the endpoint is always http://127.0.0.1:<port>/v2/check, whatever else is passed', () => {
  const url = grammarEndpoint(8081)
  assert.equal(url.href, 'http://127.0.0.1:8081/v2/check')
  assert.equal(url.hostname, '127.0.0.1')
  for (const v of ['127.0.0.1@evil.example', '8081@evil.example', 'evil.example:8081', '[::1]', 'localhost', '8081/..//evil']) {
    assert.throws(() => grammarEndpoint(v), /Invalid/)
  }
})

test('the request carries only the text and the language, and refuses redirects', () => {
  const r = grammarRequest('Hallo Welt', 'de')
  assert.equal(r.method, 'POST')
  assert.equal(r.redirect, 'error')
  assert.deepEqual([...new URLSearchParams(r.body).entries()], [['text', 'Hallo Welt'], ['language', 'de-DE']])
  assert.equal(new URLSearchParams(grammarRequest('x', 'en').body).get('language'), 'en-US')
  assert.equal(new URLSearchParams(grammarRequest('x', 'auto').body).get('language'), 'auto')
  assert.equal(new URLSearchParams(grammarRequest('x', 'fr; rm').body).get('language'), 'auto')
  assert.throws(() => grammarRequest(5, 'en'))
})

test('the answer is mapped to offset, length, message, replacements and rule; bad entries are dropped', () => {
  const text = 'He go home'
  const matches = mapGrammarAnswer({
    matches: [
      { offset: 3, length: 2, message: 'Use goes', replacements: [{ value: 'goes' }, { value: 'went' }, {}, { value: 7 }], rule: { id: 'AGREE' }, extra: 'ignored' },
      { offset: 9, length: 5, message: 'out of range' },
      { offset: -1, length: 1, message: 'negative' },
      { offset: 0, length: 1, message: '' },
      { offset: 0, length: 1 },
      null,
      { offset: 0, length: 2, message: 'No rule', replacements: 'x' },
    ],
  }, text.length)
  assert.deepEqual(matches, [
    { offset: 3, length: 2, message: 'Use goes', replacements: ['goes', 'went'], rule: 'AGREE' },
    { offset: 0, length: 2, message: 'No rule', replacements: [], rule: '' },
  ])
})

test('an answer without a matches list is refused; the list is capped', () => {
  for (const a of [null, 'x', {}, { matches: 'no' }]) assert.throws(() => mapGrammarAnswer(a, 10))
  const many = { matches: Array.from({ length: 300 }, () => ({ offset: 0, length: 1, message: 'm' })) }
  assert.equal(mapGrammarAnswer(many, 10).length, 100)
})

const ok = (body) => async () => new Response(JSON.stringify(body), { status: 200 })

test('checkGrammar maps a good answer and sends one request to the loopback address', async () => {
  const seen = []
  const fetchImpl = async (url, init) => { seen.push([String(url), init]); return ok({ matches: [{ offset: 0, length: 2, message: 'm' }] })() }
  const out = await checkGrammar({ text: 'He go', lang: 'en', port: 9000, fetchImpl })
  assert.equal(out.length, 1)
  assert.equal(seen.length, 1)
  assert.equal(seen[0][0], 'http://127.0.0.1:9000/v2/check')
  assert.ok(seen[0][1].signal instanceof AbortSignal)
})

test('checkGrammar turns a refused connection, a timeout, an error status and junk into readable errors', async () => {
  const refuse = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) }
  await assert.rejects(checkGrammar({ text: 'x', lang: 'en', port: 9000, fetchImpl: refuse }), (e) => e instanceof GrammarError && e.status === 503 && /No LanguageTool server is running on 127\.0\.0\.1:9000/.test(e.message))
  const slow = async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }) }
  await assert.rejects(checkGrammar({ text: 'x', lang: 'en', port: 9000, fetchImpl: slow }), (e) => e.status === 504)
  await assert.rejects(checkGrammar({ text: 'x', lang: 'en', port: 9000, fetchImpl: async () => new Response('no', { status: 500 }) }), (e) => e.status === 502)
  await assert.rejects(checkGrammar({ text: 'x', lang: 'en', port: 9000, fetchImpl: async () => new Response('<html>', { status: 200 }) }), (e) => e.status === 502)
  await assert.rejects(checkGrammar({ text: 'x', lang: 'en', port: 9000, fetchImpl: ok({ nope: 1 }) }), (e) => e.status === 502)
  await assert.rejects(checkGrammar({ text: 'x', lang: 'en', port: '127.0.0.1@evil.example', fetchImpl: ok({ matches: [] }) }), /Invalid/)
})
