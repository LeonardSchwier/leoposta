import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findMailEvents } from './mailEvents.js'
import { bookingsInHtml } from './mailMarkup.js'
import { parseEvents } from './ics.js'
import { messageView } from './messageView.js'

const SENT = '2026-12-26T10:00:00.000Z'
const ld = (data) => `<html><body><p>Thanks</p><script type="application/ld+json">${JSON.stringify(data)}</script></body></html>`
const flight = {
  '@context': 'http://schema.org', '@type': 'FlightReservation', reservationNumber: 'ABC123', reservationStatus: 'http://schema.org/ReservationConfirmed',
  reservationFor: {
    '@type': 'Flight', flightNumber: '17', airline: { iataCode: 'XY' },
    departureAirport: { name: 'Berlin', iataCode: 'BER' }, arrivalAirport: { name: 'Rome' },
    departureTime: '2027-01-12T09:00:00+01:00', arrivalTime: '2027-01-12T11:00:00+01:00'
  }
}
const find = (more) => findMailEvents({ html: '', text: '', subject: 'Hello', messageDate: SENT, messageId: '<a@example.test>', sender: 'shop@shop.test', bulk: false, ...more })

test('a JSON-LD flight reservation becomes an event with a calendar object', () => {
  const [event, ...rest] = find({ html: ld(flight) })
  assert.equal(rest.length, 0)
  assert.equal(event.title, 'Flight XY17 Berlin → Rome')
  assert.equal(event.kind, 'booking')
  assert.deepEqual([event.start, event.end, event.allDay], ['20270112T080000Z', '20270112T100000Z', false])
  const [parsed] = parseEvents(event.ics)
  assert.equal(parsed.uid, event.uid)
  assert.equal(parsed.summary, event.title)
  assert.match(event.ics.split('\r\n ').join(''), /Booking reference: ABC123/)
  assert.equal(find({ html: ld(flight) })[0].uid, event.uid)
})

test('a microdata lodging reservation covers check-in to check-out', () => {
  const html = `<div itemscope itemtype="http://schema.org/LodgingReservation">
    <meta itemprop="reservationNumber" content="H-7">
    <div itemprop="reservationFor" itemscope itemtype="http://schema.org/LodgingBusiness">
      <span itemprop="name">Hotel <b>Muster</b> &amp; Sons</span>
      <div itemprop="address" itemscope itemtype="http://schema.org/PostalAddress"><span itemprop="addressLocality">Musterstadt</span></div>
    </div>
    <time itemprop="checkinDate" datetime="2027-02-01">1 Feb</time>
    <time itemprop="checkoutDate" datetime="2027-02-03">3 Feb</time>
  </div>`
  const [event] = find({ html })
  assert.deepEqual([event.title, event.location, event.start, event.end, event.allDay], ['Hotel Muster & Sons', 'Musterstadt', '20270201', '20270204', true])
  assert.match(event.ics, /DTSTART;VALUE=DATE:20270201\r\nDTEND;VALUE=DATE:20270204/)
})

test('other reservation types, also inside @graph', () => {
  const titles = bookingsInHtml(ld({ '@graph': [
    { '@type': 'TrainReservation', reservationFor: { departureStation: { name: 'A' }, arrivalStation: { name: 'B' }, departureTime: '2027-01-01T10:00' } },
    { '@type': 'FoodEstablishmentReservation', startTime: '2027-01-02T19:00', reservationFor: { name: 'Roma' } },
    { '@type': 'EventReservation', reservationFor: { name: 'Concert', startDate: '2027-01-03T20:00:00Z' } },
    { '@type': 'RentalCarReservation', pickupTime: '2027-01-04T08:00', provider: { name: 'Cars' } },
    { '@type': 'BusReservation', reservationFor: { departureTime: '2027-01-05T08:00' } }
  ] })).map((e) => e.title)
  assert.deepEqual(titles, ['Train A → B', 'Table at Roma', 'Concert', 'Rental car Cars', 'Bus'])
})

test('cancelled, unknown, broken and undated markup offers nothing', () => {
  for (const html of [
    ld({ ...flight, reservationStatus: 'http://schema.org/ReservationCancelled' }),
    ld({ '@type': 'Event', name: 'Advert', startDate: '2027-01-01T10:00' }),
    ld({ '@type': 'FlightReservation', reservationFor: { departureTime: 'tomorrow' } }),
    ld({ '@type': 'toString' }),
    ld({ '@type': { toString: 1, valueOf: 1 } }),
    ld({ '@type': 'LodgingReservation', checkinDate: { toString: 1 }, reservationFor: { name: { toString: 1 } } }),
    '<script type="application/ld+json">{ not json</script>',
    '<script>alert(1)</script><div itemscope></div>'
  ]) assert.deepEqual(bookingsInHtml(html), [], html)
})

test('hostile markup is bounded and cannot set prototypes or break the calendar object', () => {
  const started = performance.now()
  bookingsInHtml(`<div itemscope>${'<div>'.repeat(200_000)}${'</p></b>'.repeat(50_000)}`)
  assert.ok(performance.now() - started < 1500)
  assert.deepEqual(bookingsInHtml(`${'<div itemscope itemprop="a">'.repeat(100_000)}`), [])
  assert.deepEqual(bookingsInHtml(`<script type="application/ld+json">${'['.repeat(50_000)}${']'.repeat(50_000)}</script>`), [])
  bookingsInHtml('<div itemscope><meta itemprop="__proto__" content="x"></div>')
  assert.equal(({}).x, undefined)
  const [event] = find({ html: ld({ '@type': 'FoodEstablishmentReservation', startTime: '2027-01-02T19:00', reservationFor: { name: 'Roma\r\nEND:VEVENT\r\nBEGIN:VEVENT' } }) })
  assert.equal(event.ics.match(/^BEGIN:VEVENT/gm).length, 1)
  assert.equal(bookingsInHtml(ld(Array.from({ length: 50 }, (_, i) => ({ ...flight, reservationFor: { ...flight.reservationFor, flightNumber: String(i) } })))).length, 5)
})

test('dates in the text take the subject as title, only without markup and not in bulk mail', () => {
  const text = 'Passt dir der 12.01.2027 um 14 Uhr?'
  const [event] = find({ text, subject: 'AW: Re: Planung' })
  assert.deepEqual([event.title, event.kind, event.start], ['Planung', 'date', '20270112T140000'])
  assert.match(event.ics, /DTSTART:20270112T140000\r\nDTEND:20270112T150000\r\n/)
  assert.deepEqual(find({ text, bulk: true }), [])
  assert.deepEqual(find({ text, html: ld(flight) }).map((e) => e.kind), ['booking'])
})

test('a message view carries the events, none beside an invitation', async () => {
  const head = { id: '1', from: 'Shop', fromAddress: 'shop@shop.test', to: [], cc: [], bcc: [], subject: 'Termin', date: SENT, messageId: '<m@example.test>' }
  const view = (lines) => messageView({ head, source: Buffer.from(lines.join('\r\n')), flags: [], acct: { email: 'erika@example.test' }, folder: 'INBOX', uid: 1 })
  const plain = await view(['Subject: Termin', 'Content-Type: text/plain', '', 'Am 12.01.2027 um 14:00.'])
  assert.equal(plain.events.length, 1)
  const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:u', 'DTSTART:20270112T140000Z', 'END:VEVENT', 'END:VCALENDAR']
  const invited = await view(['Content-Type: multipart/alternative; boundary="b"', '', '--b', 'Content-Type: text/plain', '', 'Am 12.01.2027 um 14:00.', '--b', 'Content-Type: text/calendar', '', ...ics, '--b--', ''])
  assert.ok(invited.invitation)
  assert.deepEqual(invited.events, [])
})
