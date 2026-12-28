import { test } from 'node:test'
import assert from 'node:assert/strict'
import { messageRange } from './mailRange.js'

test('messageRange: empty mailbox (exists=0) is flagged empty so callers skip FETCH', () => {
  const r = messageRange(0, 50, 0)
  assert.equal(r.empty, true)
})

test('messageRange: fewer messages than the limit returns the full folder', () => {
  const r = messageRange(10, 50, 0)
  assert.equal(r.empty, false)
  assert.equal(r.start, 1)
  assert.equal(r.end, 10)
})

test('messageRange: more messages than the limit returns the newest `limit`', () => {
  const r = messageRange(120, 50, 0)
  assert.equal(r.empty, false)
  assert.equal(r.start, 71)
  assert.equal(r.end, 120)
})

test('messageRange: offset skips the newest messages already shown (load more)', () => {
  const r = messageRange(120, 50, 30)
  assert.equal(r.empty, false)
  assert.equal(r.start, 41)
  assert.equal(r.end, 90)
})

test('messageRange: consecutive pages cover the folder once, without gaps or repeats', () => {
  const seen = []
  for (let offset = 0; ; offset += 50) {
    const r = messageRange(120, 50, offset)
    if (r.empty) break
    for (let i = r.end; i >= r.start; i--) seen.push(i)
  }
  assert.deepEqual(seen, Array.from({ length: 120 }, (_, i) => 120 - i))
})

test('messageRange: an offset past the oldest message is empty', () => {
  assert.equal(messageRange(120, 50, 120).empty, true)
  assert.equal(messageRange(120, 50, 200).empty, true)
})

test('messageRange: single message folder is still fetched', () => {
  const r = messageRange(1, 50, 0)
  assert.equal(r.empty, false)
  assert.equal(r.start, 1)
  assert.equal(r.end, 1)
})

test('ascending pages start at the oldest end and stop after the final partial page', () => {
  assert.deepEqual(messageRange(52, 50, 0, true), { empty: false, start: 1, end: 50 })
  assert.deepEqual(messageRange(52, 50, 50, true), { empty: false, start: 51, end: 52 })
  assert.equal(messageRange(52, 50, 52, true).empty, true)
})
