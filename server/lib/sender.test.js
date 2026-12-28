import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanAliases, cleanCatchAll, senderOf, senderProblem } from './sender.js'

const acct = { email: 'erika@example.test', name: 'Erika', aliases: [{ email: 'shop@example.test', name: 'Muster Shop' }], catchAll: 'muster.example' }

test('the sender is the account, an alias or an address of the catch-all domain', () => {
  assert.deepEqual(senderOf(acct), { name: 'Erika', address: 'erika@example.test' })
  assert.deepEqual(senderOf(acct, 'SHOP@example.test'), { name: 'Muster Shop', address: 'shop@example.test' })
  assert.deepEqual(senderOf(acct, 'news@muster.example'), { name: 'Erika', address: 'news@muster.example' })
})

test('any other address is refused, look-alike domains and header tricks included', () => {
  for (const from of ['other@example.test', 'a@evil-muster.example', 'a@muster.example.test', 'a@b@muster.example', 'x <a@muster.example>', 'a\r\nBcc: z@example.test@muster.example']) {
    assert.throws(() => senderOf(acct, from), { code: 'unknown_sender' }, from)
  }
})

test('stored addresses and the catch-all domain are cleaned', () => {
  assert.deepEqual(cleanAliases([{ email: ' a@example.test ', name: 'A\r\nX: y' }, { email: 'A@example.test' }, { email: 'nonsense' }, null]), [{ email: 'a@example.test', name: 'A X: y' }])
  assert.equal(cleanCatchAll('@Muster.Example'), 'muster.example')
  for (const bad of ['', 'example', 'a@b.example', 'exa mple.test', '*.example.test']) assert.equal(cleanCatchAll(bad), '', bad)
})

test('a mistyped address or domain is named instead of dropped', () => {
  assert.match(senderProblem({ aliases: [{ email: 'a@example.test b@example.test' }] }), /a@example\.test b@example/)
  assert.match(senderProblem({ catchAll: '*@example.test' }), /catch-all/)
  assert.equal(senderProblem({ aliases: [{ email: 'a@example.test', name: '' }], catchAll: '' }), null)
})

test('catch-all domains are normalized together and checked individually', () => {
  const catchAll = ' @First.Test \r\n\nsecond.test\nFIRST.test'
  assert.equal(senderProblem({ catchAll }), null)
  assert.equal(cleanCatchAll(catchAll), 'first.test\nsecond.test')
  for (const address of ['one@first.test', 'two@SECOND.test']) {
    assert.equal(senderOf({ ...acct, catchAll }, address).address, address)
  }
  assert.throws(() => senderOf({ ...acct, catchAll }, 'three@sub.second.test'), /sender/)
  assert.match(senderProblem({ catchAll: 'first.test\nbad entry\nsecond.test' }), /bad entry/)
})
