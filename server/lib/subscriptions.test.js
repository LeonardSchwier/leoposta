import { test } from 'node:test'
import f from '../../docs/contracts/calendar-subscriptions.json' with { type: 'json' }
import assert from 'node:assert/strict'
import {
  normalizeUrl, downloadCalendar, checkCalendar, subscribedEvents, createSubscriptionCache, SubscriptionError,
  MAX_EVENTS, MAX_OCCURRENCES, REFRESH_MS, RETRY_MS
} from './subscriptions.js'

const wrap = (body) => `BEGIN:VCALENDAR\r\n${body}END:VCALENDAR\r\n`
const event = (uid, extra = '') => `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:20260101T100000Z\r\n${extra}END:VEVENT\r\n`

test('webcal becomes https; local hosts, ports and credentials are refused', () => {
  assert.equal(normalizeUrl(' webcal://calendar.example.test/a.ics?key=1#x '), 'https://calendar.example.test/a.ics?key=1')
  assert.equal(normalizeUrl('WEBCALS://calendar.example.test/a.ics'), 'https://calendar.example.test/a.ics')
  for (const url of ['https://2130706433/', 'https://intranet/a.ics', 'https://a.localhost/', 'https://u:p@calendar.example.test/', 'ftp://calendar.example.test/', 'nonsense']) {
    assert.throws(() => normalizeUrl(url), SubscriptionError, url)
  }
})

test('a name that resolves to this computer is not fetched', async () => {
  await assert.rejects(downloadCalendar('https://localhost/a.ics', { override: '' }), /local or private network/)
})

test('too large, unreachable and redirected answers are told apart', async () => {
  const failing = (message) => downloadCalendar('https://calendar.example.test/a.ics', { fetcher: async () => { throw new Error(message) } })
  await assert.rejects(failing('The answer is too large'), /larger than 2 MB/)
  await assert.rejects(failing('Only https addresses of public hosts are fetched'), /redirects to an address/)
  await assert.rejects(failing('socket hang up'), /cannot be reached/)
})

test('the number of events is bounded in every spelling the parser reads', () => {
  for (const begin of ['BEGIN:VEVENT', 'BEGIN: VEVENT', 'begin:vevent ', 'BEGIN:\tVEVENT']) {
    const one = event('a').replace('BEGIN:VEVENT', begin)
    assert.throws(() => checkCalendar(wrap(one.repeat(MAX_EVENTS + 1))), /more than/, begin)
  }
})

test('the length of a repeat rule is bounded in every spelling the parser reads', () => {
  const rule = `FREQ=DAILY;BYMONTHDAY=${'1,'.repeat(600)}1\r\n`
  for (const name of ['RRULE:', 'X.RRULE:', 'RRULE :', ' \r\nrrule:', 'RRULE;X=1:', 'RR\r\n ULE:']) {
    const line = name.startsWith(' ') ? name.slice(3) : name
    assert.throws(() => checkCalendar(wrap(event('a', `${line}${rule}`))), /repeat rule/, name)
  }
})

test('repeated and impossible BY values count once or not at all', () => {
  const ics = wrap(event('a', `RRULE:FREQ=YEARLY;COUNT=3;BYMONTH=${'1,'.repeat(200)}99;BYMONTHDAY=${'1,'.repeat(200)}400\r\n`))
  const { events, truncated } = subscribedEvents(ics, Date.UTC(2026, 0, 1), Date.UTC(2030, 0, 1))
  assert.deepEqual([events.map((e) => e.start.slice(0, 8)), truncated], [['20260101', '20270101', '20280101'], false])
})

test('an endless series is cut off and reported', () => {
  const ics = wrap(event('a', 'RRULE:FREQ=DAILY\r\n') + event('b', 'RRULE:FREQ=DAILY\r\n').repeat(8))
  const { events, truncated } = subscribedEvents(ics, Date.UTC(2026, 0, 1), Date.UTC(2027, 0, 1))
  assert.equal(events.length, MAX_OCCURRENCES)
  assert.equal(truncated, true)
})

test('the copy is fetched again only after the interval, and kept when that fails', async () => {
  let clock = 0
  let calls = 0
  let down = false
  const cache = createSubscriptionCache({ now: () => clock, download: async () => { calls++; if (down) throw new SubscriptionError('The calendar server cannot be reached.'); return `copy ${calls}` } })
  const sub = { id: '1', url: 'https://calendar.example.test/a.ics' }
  const [a, b] = await Promise.all([cache.read(sub), cache.read(sub)])
  assert.deepEqual([a.ics, b.ics, calls], ['copy 1', 'copy 1', 1])
  clock = REFRESH_MS
  down = true
  assert.deepEqual(await cache.read(sub), { ics: 'copy 1', warning: 'The calendar server cannot be reached.' })
  await cache.read(sub)
  assert.equal(calls, 2)
  clock += RETRY_MS
  down = false
  assert.deepEqual(await cache.read(sub), { ics: 'copy 3', warning: '' })
  cache.drop('1')
  down = true
  await assert.rejects(cache.read(sub), /cannot be reached/)
})

test('a calendar needs its terminator but may contain no events', () => {
  assert.throws(() => checkCalendar(f.invalid), SubscriptionError)
  assert.equal(checkCalendar(f.empty), f.empty)
})

test('a calendar cannot end inside an unfinished event', () => {
  assert.throws(() => checkCalendar(wrap(`BEGIN:VEVENT\r\nUID:${f.uid}\r\n`)), SubscriptionError)
})

test('a primed feed refreshes at the exact hour from completion and keeps its events on a truncated download', async () => {
  const start = Date.parse(f.instant)
  let clock = start
  let calls = 0
  const sub = { id: f.uid, url: normalizeUrl(f.url) }
  const fresh = wrap(event(f.uid, `SUMMARY:${f.second}\r\n`))
  const cache = createSubscriptionCache({
    now: () => clock,
    download: url => downloadCalendar(url, { fetcher: async target => {
      assert.equal(target, sub.url)
      calls++
      clock += 7000
      return { status: 200, body: Buffer.from(calls === 1 ? fresh : f.invalid) }
    } })
  })
  cache.prime(sub.id, f.empty)
  clock = start + f.refreshMs - 1
  assert.deepEqual(await cache.read(sub), { ics: f.empty, warning: '' })
  assert.equal(calls, 0)
  clock++
  assert.deepEqual(await cache.read(sub), { ics: fresh, warning: '' })
  assert.equal(calls, 1)
  const completed = clock
  clock = completed + f.refreshMs - 1
  assert.deepEqual(await cache.read(sub), { ics: fresh, warning: '' })
  assert.equal(calls, 1)
  clock++
  const stale = await cache.read(sub)
  assert.equal(calls, 2)
  assert.equal(stale.ics, fresh)
  assert.ok(stale.warning)
  assert.deepEqual(await cache.read(sub), stale)
  assert.equal(calls, 2)
})

test('two consecutive calendars do not form one subscription', () => {
  assert.throws(() => checkCalendar(f.empty + f.empty), SubscriptionError)
})

test('an event cannot end without a matching start', () => {
  assert.throws(() => checkCalendar(wrap('END:VEVENT\r\n')), SubscriptionError)
})

test('a calendar cannot close before its time zone', () => {
  assert.throws(() => checkCalendar(wrap('BEGIN:VTIMEZONE\r\n')), SubscriptionError)
})

test('only one calendar may be at the top level and components must close in reverse order', () => {
  for (const text of [
    event(f.uid) + f.empty, f.empty + event(f.uid), wrap(f.empty),
    wrap('BEGIN:VEVENT\r\nBEGIN:VALARM\r\nEND:VEVENT\r\nEND:VALARM\r\n'),
    wrap('BEGIN:X-ITEM\r\n'.repeat(64) + 'END:X-ITEM\r\n'.repeat(64))
  ]) assert.throws(() => checkCalendar(text), SubscriptionError)
})

test('a complete calendar accepts a byte order mark, folded text and up to 64 open components', () => {
  const valid = '\uFEFF' + wrap(event(f.uid, 'SUMMARY:Garden\r\n  tour\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nEND:VALARM\r\n'))
  assert.equal(checkCalendar(valid), valid)
  const deep = wrap('BEGIN:X-ITEM\r\n'.repeat(63) + 'END:X-ITEM\r\n'.repeat(63))
  assert.equal(checkCalendar(deep), deep)
})
