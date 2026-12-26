import { test } from 'node:test'
import assert from 'node:assert/strict'
import { datesInText } from './mailDates.js'
import { linearTime, describeTiming } from '../testing/linearTime.js'

const SENT = '2026-12-26T10:00:00.000Z'
const spans = (text, sent = SENT) => datesInText(text, sent).map((e) => [e.start, e.end])

test('German dates with a time', () => {
  for (const [text, start, end = ''] of [
    ['Wir treffen uns am 12.01.2027 um 14:30 Uhr.', '20270112T143000'],
    ['Termin: Dienstag, den 12. Januar 2027, 14 Uhr', '20270112T140000'],
    ['am 12.1. ab 9.30 Uhr', '20270112T093000'],
    ['12. Januar von 14 bis 16 Uhr', '20270112T140000', '20270112T160000'],
    ['Datum: 03.02.2027\nUhrzeit: 18:15', '20270203T181500'],
    ['3. März 2027, 10:00–11:30 Uhr', '20270303T100000', '20270303T113000']
  ]) assert.deepEqual(spans(text), [[start, end]], text)
})

test('English and ISO dates with a time', () => {
  for (const [text, start, end = ''] of [
    ['Let us meet on January 12, 2027 at 3 pm.', '20270112T150000'],
    ['Dinner on 12th of January at 7:30pm', '20270112T193000'],
    ['Jan 12 from 3 to 4 pm', '20270112T150000', '20270112T160000'],
    ['the call is 12 January 2027, 09:00 - 09:45', '20270112T090000', '20270112T094500'],
    ['Start: 2027-01-12 15:00 UTC', '20270112T150000Z'],
    ['12.01.2027, 15:00 CET', '20270112T140000Z']
  ]) assert.deepEqual(spans(text), [[start, end]], text)
})

test('what is not offered', () => {
  for (const text of [
    'Your invoice of 12.01.2027 is attached.',
    'Offer valid until January 31, 2027.',
    'We met on 3 December 2026 at 14:00.',
    'Rechnung vom 12.03.2026 um 14:00 Uhr',
    'Version 1.2.3 14:00',
    'Call +49 30 12.01.2027',
    'Sent 26.12.2026 11:00',
    'you may 5 at 3pm',
    'Meeting on 31.02.2027 at 10:00',
    'Meeting 12.01.2027 at 10:00 PST',
    'Meeting 12.01.2027 at 25:00',
    'On January 12 we have 3 rooms.',
    '> am 12.01.2027 um 14:00 Uhr',
    'Hello\n-- \nOpen day 12.01.2027 14:00',
    '-----Original Message-----\n12.01.2027 14:00',
    'on 3 December at 10:00'
  ]) assert.deepEqual(spans(text), [], text)
})

test('the year of a date without one comes from the mail date', () => {
  assert.deepEqual(spans('am 28.12. um 10:00'), [['20261228T100000', '']])
  assert.deepEqual(spans('am 2. Januar um 10:00'), [['20270102T100000', '']])
})

test('at most three events, each once, with the line they came from', () => {
  const found = datesInText([1, 2, 2, 3, 4].map((d) => `Treffen am ${d}.02.2027 um 10:00`).join('\n'), SENT)
  assert.deepEqual(found.map((f) => f.start), ['20270201T100000', '20270202T100000', '20270203T100000'])
  assert.equal(found[0].context, 'Treffen am 1.02.2027 um 10:00')
  assert.deepEqual(datesInText('12.01.2027 14:00', 'not a date'), [])
})

test('reading dates stays linear on hostile text', () => {
  for (const unit of ['1.', '12.01.2027 ', '1 ', 'Jan 1 ', '12.01.2027\n', '> ', 'a']) {
    const r = linearTime((n) => { const text = unit.repeat(Math.ceil(n / unit.length)); return () => datesInText(text, SENT) })
    assert.ok(r.ok, `${JSON.stringify(unit)}: ${describeTiming(r)}`)
  }
})
