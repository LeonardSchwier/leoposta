import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeScope, sinceOf, isCopied, DEFAULT_SCOPE } from './scope.js'

test('the default copies everything', () => {
  assert.deepEqual(DEFAULT_SCOPE, { scope: 'all', skip: [] })
  assert.deepEqual(normalizeScope({ scope: 'all' }), { scope: 'all', skip: [] })
})

test('a scope must be one of all, 12m, 3m and skip a list of folder names', () => {
  assert.equal(normalizeScope(null), null)
  assert.equal(normalizeScope('all'), null)
  assert.equal(normalizeScope({ scope: 'week' }), null)
  assert.equal(normalizeScope({ scope: 'all', skip: 'Archive' }), null)
  assert.equal(normalizeScope({ scope: 'all', skip: [1] }), null)
  assert.equal(normalizeScope({ scope: 'all', skip: [''] }), null)
  assert.equal(normalizeScope({ scope: 'all', skip: ['x'.repeat(501)] }), null)
  assert.equal(normalizeScope({ scope: 'all', skip: Array.from({ length: 501 }, (_, i) => `f${i}`) }), null)
})

test('skip is sorted and without duplicates, and INBOX can never be skipped', () => {
  assert.deepEqual(normalizeScope({ scope: '3m', skip: ['b', 'a', 'b', 'INBOX', 'inbox'] }), { scope: '3m', skip: ['a', 'b'] })
})

test('the window starts at midnight UTC, 12 or 3 months back; everything has no window', () => {
  const now = new Date('2026-12-13T15:30:00Z')
  assert.equal(sinceOf('all', now), null)
  assert.equal(sinceOf('12m', now).toISOString(), '2025-12-13T00:00:00.000Z')
  assert.equal(sinceOf('3m', now).toISOString(), '2026-09-13T00:00:00.000Z')
  assert.equal(sinceOf('3m', new Date('2026-02-10T08:00:00Z')).toISOString(), '2025-11-10T00:00:00.000Z')
})

test('isCopied is true for everything except skipped folders, and always for INBOX', () => {
  const cfg = { scope: 'all', skip: ['Archive', 'INBOX'] }
  assert.equal(isCopied(cfg, 'Archive'), false)
  assert.equal(isCopied(cfg, 'Sent'), true)
  assert.equal(isCopied(cfg, 'INBOX'), true)
  assert.equal(isCopied(cfg, 'Inbox'), true)
})
