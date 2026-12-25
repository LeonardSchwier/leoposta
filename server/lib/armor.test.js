import { test } from 'node:test'
import assert from 'node:assert/strict'
import { armorLine, armoredBlock, armoredBlocks, PRIVATE_KEY_BLOCK } from './armor.js'

test('armorLine builds the OpenPGP armor header and footer lines', () => {
  assert.equal(armorLine('BEGIN', 'MESSAGE'), ['-----BEGIN', 'PGP', 'MESSAGE-----'].join(' '))
  assert.equal(armorLine('END', PRIVATE_KEY_BLOCK), ['-----END', 'PGP', 'PRIVATE', 'KEY', 'BLOCK-----'].join(' '))
})

test('armoredBlock finds the first complete block and its position; armoredBlocks finds all', () => {
  const b = (label, text) => `${armorLine('BEGIN', label)}\n${text}\n${armorLine('END', label)}`
  const one = b('MESSAGE', 'AAA')
  const two = b('MESSAGE', 'BBB')
  const text = `before\n${one}\nmiddle\n${two}\nafter`
  const found = armoredBlock(text, 'MESSAGE')
  assert.equal(found.block, one)
  assert.equal(text.slice(0, found.start) + text.slice(found.end), `before\n\nmiddle\n${two}\nafter`)
  assert.deepEqual(armoredBlocks(text, 'MESSAGE'), [one, two])
  assert.equal(armoredBlock(armorLine('BEGIN', 'MESSAGE'), 'MESSAGE'), null)
  assert.equal(armoredBlock(armorLine('END', 'MESSAGE') + armorLine('BEGIN', 'MESSAGE'), 'MESSAGE'), null)
  assert.deepEqual(armoredBlocks('no block', 'MESSAGE'), [])
  const signed = `${armorLine('BEGIN', 'SIGNED MESSAGE')}\nhi\n${armorLine('BEGIN', 'SIGNATURE')}\nx\n${armorLine('END', 'SIGNATURE')}`
  assert.equal(armoredBlock(`a ${signed} b`, 'SIGNED MESSAGE', 'SIGNATURE').block, signed)
})
