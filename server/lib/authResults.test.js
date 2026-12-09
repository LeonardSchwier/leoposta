import { test } from 'node:test'
import assert from 'node:assert/strict'
import { authResults } from './authResults.js'
import { linearTime, describeTiming } from '../testing/linearTime.js'

const lines = (...hs) => hs.map((line) => ({ key: line.slice(0, line.indexOf(':')).toLowerCase(), line }))

test('reads spf, dkim with header.d, dmarc and the authserv-id from the topmost header, and the by host of the topmost Received', () => {
  const a = authResults(lines(
    'Received: from mx1.mail.example.test (mx1.mail.example.test [192.0.2.1])\r\n\tby imap.mail.example.test (Postfix) with ESMTPS id 4F2;\r\n\tTue, 8 Dec 2026 10:00:00 +0100',
    'Authentication-Results: mx1.mail.example.test;\r\n\tspf=pass (sender IP is 198.51.100.7) smtp.mailfrom=news@shop.example.test;\r\n\tdkim=pass (2048-bit key) header.d=shop.example.test header.s=s1;\r\n\tdmarc=pass (p=reject dis=none) header.from=shop.example.test',
    'Authentication-Results: forged.example.test; dmarc=fail',
    'Received: from relay.shop.example.test by mx1.mail.example.test'
  ))
  assert.deepEqual(a, {
    authservId: 'mx1.mail.example.test',
    receivedBy: 'imap.mail.example.test',
    spf: 'pass',
    dkim: [{ result: 'pass', domain: 'shop.example.test' }],
    dmarc: 'pass'
  })
})

test('comments, quoted strings, upper case, a version number and several dkim results', () => {
  const a = authResults(lines(
    'Authentication-Results: (outer (nested; dmarc=pass)) MX.Example.Test 1; DKIM=fail (bad "sig; x") header.d=a.example.test; dkim=pass header.d="b.example.test"; SPF=SoftFail; dmarc=none'
  ))
  assert.equal(a.authservId, 'mx.example.test')
  assert.equal(a.spf, 'softfail')
  assert.equal(a.dmarc, 'none')
  assert.deepEqual(a.dkim, [{ result: 'fail', domain: 'a.example.test' }, { result: 'pass', domain: 'b.example.test' }])
  assert.equal(a.receivedBy, '')
})

test('no header, "none" and garbage give no results', () => {
  assert.equal(authResults(lines('Subject: hi')), null)
  assert.equal(authResults([]), null)
  assert.equal(authResults(undefined), null)
  assert.deepEqual(authResults(lines('Authentication-Results: mx.example.test; none')), { authservId: 'mx.example.test', receivedBy: '', spf: '', dkim: [], dmarc: '' })
  assert.deepEqual(authResults(lines('Authentication-Results: ;;; = ; dkim= ; spf')), { authservId: '', receivedBy: '', spf: '', dkim: [], dmarc: '' })
  const unclosed = authResults(lines('Authentication-Results: mx.example.test; spf=pass (open comment; dmarc=pass'))
  assert.equal(unclosed.spf, 'pass')
  assert.equal(unclosed.dmarc, '')
})

test('a result value is only a token: no injected markup or spaces come through', () => {
  const a = authResults(lines('Authentication-Results: mx.example.test; dmarc=<b>pass</b>; spf=pass<script>; dkim=pass header.d=<img>'))
  assert.equal(a.dmarc, '')
  assert.equal(a.spf, '')
  assert.deepEqual(a.dkim, [{ result: 'pass', domain: '' }])
})

test('at most 20 dkim results and the first 8 KB of the header are read', () => {
  const many = Array.from({ length: 50 }, (_, i) => `dkim=pass header.d=d${i}.example.test`).join('; ')
  assert.equal(authResults(lines(`Authentication-Results: mx.example.test; ${many}`)).dkim.length, 20)
  const late = authResults(lines(`Authentication-Results: mx.example.test; spf=pass smtp.x=${'a'.repeat(9000)}; dmarc=fail`))
  assert.equal(late.spf, 'pass')
  assert.equal(late.dmarc, '')
})

test('parsing takes linear time in the header length, whatever the sender puts in', () => {
  for (const unit of ['(', '"', '; dkim=pass', '( "', '\\(', 'a=b ']) {
    const t = linearTime((n) => {
      const h = lines(`Authentication-Results: mx.example.test; ${unit.repeat(n)}`, `Received: ${unit.repeat(n)} by x.example.test`)
      return () => authResults(h)
    })
    assert.ok(t.ok, `${JSON.stringify(unit)}: ${describeTiming(t)}`)
  }
})
