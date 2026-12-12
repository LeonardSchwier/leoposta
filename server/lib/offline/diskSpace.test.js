import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasFreeSpace, FLOOR_BYTES } from './diskSpace.js'

test('there is room when more than the floor is free, and not at or below it', () => {
  const stat = (bytes) => () => ({ bavail: bytes, bsize: 1 })
  assert.equal(hasFreeSpace('/x', { statfs: stat(FLOOR_BYTES + 1) }), true)
  assert.equal(hasFreeSpace('/x', { statfs: stat(FLOOR_BYTES) }), false)
  assert.equal(hasFreeSpace('/x', { statfs: stat(0) }), false)
})

test('the floor can be set, and a failing check does not stop the copy', () => {
  assert.equal(hasFreeSpace('/x', { statfs: () => ({ bavail: 500, bsize: 1 }), floorBytes: 100 }), true)
  assert.equal(hasFreeSpace('/x', { statfs: () => { throw new Error('no statfs') } }), true)
})

test('the real file system answers', () => {
  assert.equal(typeof hasFreeSpace('/tmp', { floorBytes: 1 }), 'boolean')
})
