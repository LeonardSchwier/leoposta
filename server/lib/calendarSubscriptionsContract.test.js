import assert from 'node:assert/strict'
import { test } from 'node:test'
import f from '../../docs/contracts/calendar-subscriptions.json' with { type: 'json' }
import {
  MAX_SUBSCRIPTIONS, REFRESH_MS, SubscriptionError, calendarName, checkCalendar, normalizeUrl
} from './subscriptions.js'

test('the calendar subscription examples use the same public address, capacity and refresh interval', () => {
  assert.equal(f.version, 1)
  assert.equal(normalizeUrl(f.url), f.httpsUrl)
  assert.equal(f.httpsUrl, 'https://' + f.host + f.path)
  assert.equal(f.maxSubscriptions, MAX_SUBSCRIPTIONS)
  assert.equal(f.refreshMs, REFRESH_MS)
})

test('the calendar title is the folded public name or the hosting domain', () => {
  assert.equal(calendarName(f.named), f.name)
  assert.equal(calendarName(f.empty), '')
  assert.equal(calendarName(f.empty) || new URL(normalizeUrl(f.url)).host, f.host)
})

for (const example of f.examples) {
  test('subscription input with ' + example.description, () => {
    if (example.valid) assert.equal(checkCalendar(example.text), example.text)
    else assert.throws(() => checkCalendar(example.text), SubscriptionError)
  })
}
