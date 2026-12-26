import { test } from 'node:test'
import assert from 'node:assert/strict'
import { certificateAddress, isHostname, normalAddress } from './address.js'

test('an address is compared without case, and an international domain in its ASCII form', () => {
  assert.equal(normalAddress(' Erika@Example.TEST '), 'erika@example.test')
  assert.equal(normalAddress('erika@bücher.test'), 'erika@xn--bcher-kva.test')
  assert.equal(normalAddress('erika@BÜCHER.test'), 'erika@xn--bcher-kva.test')
  assert.equal(normalAddress('erika@xn--bcher-kva.test'), 'erika@xn--bcher-kva.test')
  assert.equal(certificateAddress('Erika.Muster+x@Example.TEST'), 'erika.muster+x@example.test')
})

const BAD = [
  '', '@evil.test', 'ceo', 'ceo@', 'ceo@victim.test/.evil.test', 'ceo@victim.test?.evil.test', 'ceo@victim.test#.evil.test',
  'ceo@victim.test\\.evil.test', 'ceo@victim%2etest', 'ceo@evil.test@victim.test', 'ceo@@victim.test', 'ceo@victim..test', 'ceo@victim.test.',
  'ceo@.victim.test', 'ceo@-victim.test', 'ceo@victim_x.test', 'ceo@victim.test:25', 'ceo@[127.0.0.1]', 'ceo @victim.test', 'ceo\u0000@victim.test',
  'ceo@victim.test\u0000.evil.test', 'ceo\u202e@victim.test', '"ceo"@victim.test', `ceo@${'a'.repeat(64)}.test`, `${'a'.repeat(250)}@victim.test`
]

test('what is not exactly one plain address is no address', () => {
  for (const value of [...BAD, null, undefined, {}]) {
    assert.equal(normalAddress(value), null, JSON.stringify(value))
    assert.equal(certificateAddress(value), null, JSON.stringify(value))
  }
})

test('a character that only looks like or folds to an ASCII letter does not become one', () => {
  for (const value of ['ceo@ｖictim.test', 'ceo@victim。test', 'ceo@\u212Aictim.test', 'ceo@vic\u00adtim.test']) assert.equal(normalAddress(value), null, value)
  assert.notEqual(normalAddress('\u212Aarl@victim.test'), 'karl@victim.test')
  for (const value of ['erika@bücher.test', 'jörg@example.test', '\u212Aarl@victim.test']) assert.equal(certificateAddress(value), null)
})

test('a number stays the name it is', () => {
  assert.equal(isHostname('victim.test'), true)
  assert.equal(normalAddress('ceo@0x7f.1'), 'ceo@0x7f.1')
})
