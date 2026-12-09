import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listUnsubscribe } from './unsubscribe.js'
import { linearTime, describeTiming } from '../testing/linearTime.js'

const lines = (...hs) => hs.map((line) => ({ key: line.slice(0, line.indexOf(':')).toLowerCase(), line }))

test('List-Unsubscribe with https and mailto: both, the mailto split into address, subject and body', () => {
  const u = listUnsubscribe(lines(
    'List-Unsubscribe: <mailto:leave@news.example.test?subject=unsubscribe%20me&body=bye>,\r\n <https://news.example.test/u?id=42&t=x>',
    'List-Unsubscribe-Post: List-Unsubscribe=One-Click'
  ))
  assert.deepEqual(u, {
    url: 'https://news.example.test/u?id=42&t=x',
    mailto: { to: 'leave@news.example.test', subject: 'unsubscribe me', body: 'bye' },
    oneClick: true,
  })
})

test('only https and mailto are offered: http, javascript, data and file are dropped', () => {
  assert.equal(listUnsubscribe(lines('List-Unsubscribe: <http://news.example.test/u>')), null)
  assert.equal(listUnsubscribe(lines('List-Unsubscribe: <javascript:alert(1)>, <data:text/html,x>, <file:///etc/passwd>')), null)
  assert.deepEqual(listUnsubscribe(lines('List-Unsubscribe: <http://a.example.test/u>, <https://b.example.test/u>')),
    { url: 'https://b.example.test/u', mailto: null, oneClick: false })
})

test('no header, an empty one or one without <...> gives null; a mailto without address is dropped', () => {
  assert.equal(listUnsubscribe(lines('Subject: hi')), null)
  assert.equal(listUnsubscribe(lines('List-Unsubscribe: ')), null)
  assert.equal(listUnsubscribe(lines('List-Unsubscribe: https://no-brackets.example.test')), null)
  assert.equal(listUnsubscribe(lines('List-Unsubscribe: <mailto:?subject=x>')), null)
  assert.equal(listUnsubscribe(undefined), null)
})

test('a URL with credentials or an over-long one is not offered', () => {
  assert.equal(listUnsubscribe(lines('List-Unsubscribe: <https://user:pass@news.example.test/u>')), null)
  assert.equal(listUnsubscribe(lines(`List-Unsubscribe: <https://news.example.test/${'a'.repeat(3000)}>`)), null)
})

test('linear on hostile input', () => {
  for (const [label, unit] of [['<<<<', '<'], ['unclosed links', '<https://x.example.test/']]) {
    const r = linearTime((n) => { const l = lines('List-Unsubscribe: ' + unit.repeat(n / unit.length)); return () => listUnsubscribe(l) })
    assert.ok(r.ok, `${label} is not linear: ${describeTiming(r)}`)
  }
})

test('a mailto with broken percent-encoding is dropped instead of throwing', () => {
  assert.deepEqual(listUnsubscribe(lines('List-Unsubscribe: <mailto:le%E0%A4ave@news.example.test>, <https://news.example.test/u>')),
    { url: 'https://news.example.test/u', mailto: null, oneClick: false })
})
