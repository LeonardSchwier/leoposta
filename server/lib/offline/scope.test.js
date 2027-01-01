import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { normalizeScope, sinceOf, isCopied, DEFAULT_SCOPE } from './scope.js'
import { copyMail, copyStartDelay } from '../../fixtures/mailCopy.js'

const examples = JSON.parse(readFileSync(new URL('../../../docs/contracts/mail-copy.json', import.meta.url), 'utf8'))

test('a calendar month window includes the final day of a shorter month and leap February', () => {
  for (const { today, months, first } of examples.cutoffs) {
    const start = sinceOf(months + 'm', new Date(today + 'T20:33:21.000Z'))
    assert.equal(start.toISOString(), first + 'T00:00:00.000Z', today)
  }
})

test('the shared offline windows include the boundary day and never exclude Inbox', () => {
  const now = new Date(examples.asOf)
  for (const { months, archive, total } of examples.windows) {
    const config = normalizeScope({ scope: months ? months + 'm' : 'all', skip: archive ? [] : ['Archive', 'Inbox'] })
    const start = sinceOf(config.scope, now)
    const visible = examples.samples.filter(row => isCopied(config, row.folder) && (!start || new Date(row.internal) >= start))
    assert.equal(visible.length, total)
  }
})

test('one mailbox keeps its delivery dates when the copy crosses midnight UTC', () => {
  const { samples, totals } = copyMail(examples, new Date('2026-12-31T23:56:45Z'))
  assert.deepEqual(samples.map(row => row.date.toISOString().slice(0, 10)), [
    '2026-09-30', '2026-09-29', '2025-12-31', '2025-12-30', '2026-12-31'
  ])
  assert.deepEqual(totals, {
    '2026-12-30': [5, 5, 2, 1, 5],
    '2026-12-31': [5, 4, 2, 1, 5],
    '2027-01-01': [5, 3, 1, 0, 5]
  })
  for (const [date, counts] of Object.entries(totals)) {
    const now = new Date(date + 'T00:00:01Z')
    for (const [i, window] of examples.windows.entries()) {
      const first = sinceOf(window.months ? window.months + 'm' : 'all', now)
      const rows = samples.filter(row => window.archive || row.folder === 'INBOX')
      assert.equal(rows.filter(row => !first || row.date >= first).length, counts[i])
    }
  }
})

test('a later copy still includes a boundary day clamped to February', () => {
  const may = copyMail(examples, new Date('2024-05-30T23:59:59Z'))
  assert.deepEqual(may.totals['2024-05-31'], [5, 3, 2, 1, 5])
  const feb = copyMail(examples, new Date('2024-02-28T23:59:59Z'))
  assert.deepEqual(feb.totals['2024-02-29'], [5, 4, 1, 0, 5])
})

test('the browser needs one UTC day for all changes in the delivery-date example', () => {
  const delay = stamp => copyStartDelay(new Date(stamp), 150_000)
  assert.equal(delay('2026-12-31T23:57:29.999Z'), 0)
  assert.equal(delay('2026-12-31T23:57:30.000Z'), 150_000)
  assert.equal(delay('2026-12-31T23:59:59.999Z'), 1)
  assert.equal(delay('2027-01-01T00:00:00.000Z'), 0)
})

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
