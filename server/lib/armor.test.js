import { test } from 'node:test'
import assert from 'node:assert/strict'
import { armorLine, PRIVATE_KEY_BLOCK } from './armor.js'

test('armorLine builds the OpenPGP armor header and footer lines', () => {
  assert.equal(armorLine('BEGIN', 'MESSAGE'), ['-----BEGIN', 'PGP', 'MESSAGE-----'].join(' '))
  assert.equal(armorLine('END', PRIVATE_KEY_BLOCK), ['-----END', 'PGP', 'PRIVATE', 'KEY', 'BLOCK-----'].join(' '))
})
