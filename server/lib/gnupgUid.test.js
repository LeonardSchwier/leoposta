import { test } from 'node:test'
import assert from 'node:assert/strict'
import { uidAddress } from './gnupg.js'

test('uidAddress: the address of a GnuPG user ID is what stands in its last angle brackets, at its end', () => {
  assert.equal(uidAddress('Erika Muster <Erika@Example.test>'), 'erika@example.test')
  assert.equal(uidAddress('erika@example.test'), 'erika@example.test')
  assert.equal(uidAddress('Erika Muster (work\\x3a mail) <erika@example.test>'), 'erika@example.test')
  assert.equal(uidAddress('Max <erika@example.test>> <max@example.test>'), 'max@example.test')
})

test('uidAddress: a user ID that only looks like it ends in an address gives none', () => {
  for (const uid of ['Max <erika@example.test> Muster', 'Max <erika@example.test>>', 'Max <erika@example.test, max@example.test>', 'Max <erika@example.test max>', 'Max <a@b@example.test>', 'Max Muster', 'Max <@example.test>', '']) {
    assert.equal(uidAddress(uid), '', uid)
  }
})
