import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  safeRegexTest, resetSafeRegexForTests,
  REGEX_BUDGET_MS, REGEX_RETRY_MS, MAX_PATTERN_LENGTH, MAX_INPUT_LENGTH, SLOW_MEMO_TTL_MS, WINDOW_MS
} from './safeRegex.js'

beforeEach(() => resetSafeRegexForTests())

const evil = (suffix = '!') => 'a'.repeat(30) + suffix

test('safeRegexTest: matches case-insensitively, like the old inline RegExp(value, "i")', () => {
  assert.equal(safeRegexTest('invoice\\s+\\d+', 'Your INVOICE   42 is ready'), true)
  assert.equal(safeRegexTest('^receipt', 'Order receipt'), false)
})

test('safeRegexTest: an invalid or over-long pattern is a no-match, never a throw', () => {
  assert.equal(safeRegexTest('(', 'anything'), false)
  assert.equal(safeRegexTest('a'.repeat(MAX_PATTERN_LENGTH + 1), 'a'.repeat(MAX_PATTERN_LENGTH + 1)), false)
  assert.equal(safeRegexTest(undefined, 'x'), false)
  assert.equal(safeRegexTest(42, '42'), false)
})

test('safeRegexTest: tolerates a missing text', () => {
  assert.equal(safeRegexTest('^$', undefined), true)
  assert.equal(safeRegexTest('x', null), false)
})

test('safeRegexTest: a catastrophic pattern is cut off instead of blocking the event loop', (t) => {
  t.mock.method(console, 'warn', () => {})
  const started = Date.now()
  assert.equal(safeRegexTest('(a+)+$', evil()), false)
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`)
})

test('safeRegexTest: one interrupted run on a busy machine does not switch the rule off', (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  let calls = 0
  const budgets = []
  resetSafeRegexForTests({ runner: (real, ms) => {
    budgets.push(ms)
    calls += 1
    if (calls === 1) throw Object.assign(new Error('timed out'), { code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' })
    return real()
  } })
  assert.equal(safeRegexTest('^a+$', 'aaa'), true)
  assert.equal(safeRegexTest('^a+$', 'aaa'), true)
  assert.equal(warn.mock.callCount(), 0)
  assert.deepEqual(budgets.slice(0, 2), [REGEX_BUDGET_MS, REGEX_RETRY_MS])
})

test('safeRegexTest: a message that ran out of budget is skipped on repeat, other mail is not', (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  assert.equal(safeRegexTest('(a+)+$', evil()), false)
  assert.equal(warn.mock.callCount(), 1)
  const started = Date.now()
  for (let i = 0; i < 50; i += 1) assert.equal(safeRegexTest('(a+)+$', evil()), false)
  assert.ok(Date.now() - started < 200, `50 repeats took ${Date.now() - started} ms`)
  assert.equal(warn.mock.callCount(), 1)
  assert.equal(safeRegexTest('(a+)+$', 'aaa'), true)
  assert.equal(safeRegexTest('(a+)+$', 'aaa!'), false)
})

test('safeRegexTest: the skip lapses after a few minutes', (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  let now = 1_000_000
  resetSafeRegexForTests({ now: () => now })
  safeRegexTest('(a+)+$', evil())
  assert.equal(warn.mock.callCount(), 1)
  now += SLOW_MEMO_TTL_MS - 1
  safeRegexTest('(a+)+$', evil())
  assert.equal(warn.mock.callCount(), 1)
  now += 2
  safeRegexTest('(a+)+$', evil())
  assert.equal(warn.mock.callCount(), 2)
})

test('safeRegexTest: many slow-but-not-fatal matches share one CPU budget per window', (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  let now = 5_000_000
  resetSafeRegexForTests({ now: () => now })
  const started = Date.now()
  for (let i = 0; i < 40; i += 1) assert.equal(safeRegexTest('(a+)+$', evil(String.fromCharCode(33 + i))), false)
  const took = Date.now() - started
  assert.ok(took < 700, `took ${took} ms`)
  assert.ok(warn.mock.calls.some((c) => /skipping the rest of that window/.test(String(c.arguments[0]))))
  now += WINDOW_MS
  assert.equal(safeRegexTest('invoice', 'an invoice'), true)
})

test('safeRegexTest: only the first MAX_INPUT_LENGTH characters are searched', () => {
  const filler = 'x'.repeat(MAX_INPUT_LENGTH)
  assert.equal(safeRegexTest('needle', filler + 'needle'), false)
  assert.equal(safeRegexTest('needle', 'needle' + filler), true)
})
