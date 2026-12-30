import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readInvitation, storableEvent, withPartstat, buildReply, findCalendarPart, planAdd, planReply, planRemove, storedState, describeStored, findByUid } from './invitation.js'
import { unfoldLines, parseProperty, expandForRange } from './ics.js'
import { linearTime, describeTiming } from '../testing/linearTime.js'

const TZ = [
  'BEGIN:VTIMEZONE', 'TZID:Europe/Berlin',
  'BEGIN:STANDARD', 'DTSTART:19701025T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD',
  'BEGIN:DAYLIGHT', 'DTSTART:19700329T020000', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
  'END:VTIMEZONE'
]
const invite = ({ method = 'REQUEST', sequence = 2, own = 'erika@example.test', partstat = 'NEEDS-ACTION', extra = [] } = {}) => [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example Corp//Planner//EN', `METHOD:${method}`,
  ...TZ,
  'BEGIN:VEVENT',
  'UID:plan-42@example.test',
  `SEQUENCE:${sequence}`,
  'DTSTAMP:20261208T090000Z',
  'DTSTART;TZID=Europe/Berlin:20261215T100000',
  'DTEND;TZID=Europe/Berlin:20261215T113000',
  'SUMMARY:Quarterly planning\\, Q1',
  'LOCATION:Room 4',
  'ORGANIZER;CN="Max Muster":mailto:max@example.test',
  'ATTENDEE;CN="Max Muster";ROLE=CHAIR;PARTSTAT=ACCEPTED:mailto:max@example.test',
  `ATTENDEE;CN="Erika Muster";ROLE=REQ-PARTICIPANT;PARTSTAT=${partstat};RSVP=TRUE:mai`,
  ` lto:${own}`,
  ...extra,
  'END:VEVENT',
  'END:VCALENDAR', ''
].join('\r\n')

const props = (ics, comp = 'VEVENT') => {
  const lines = unfoldLines(ics)
  const a = lines.indexOf(`BEGIN:${comp}`)
  const b = lines.indexOf(`END:${comp}`)
  return lines.slice(a + 1, b).map(parseProperty).filter(Boolean)
}

test('reads an invitation: method, event, organizer, attendees and the own answer, the own address in any case', () => {
  const inv = readInvitation(invite(), ['Erika@Example.TEST'])
  assert.deepEqual(inv, {
    method: 'REQUEST',
    uid: 'plan-42@example.test',
    sequence: 2,
    dtstamp: '20261208T090000Z',
    summary: 'Quarterly planning, Q1',
    location: 'Room 4',
    start: '20261215T090000Z',
    end: '20261215T103000Z',
    allDay: false,
    recurring: false,
    recurrenceId: '',
    organizer: { address: 'max@example.test', name: 'Max Muster' },
    attendees: [
      { address: 'max@example.test', name: 'Max Muster', partstat: 'ACCEPTED' },
      { address: 'erika@example.test', name: 'Erika Muster', partstat: 'NEEDS-ACTION' }
    ],
    own: { address: 'erika@example.test', partstat: 'NEEDS-ACTION' }
  })
})

test('an all-day event, a cancel, a recurring series and a mail to someone else', () => {
  const allDay = invite({ extra: [] }).replace('DTSTART;TZID=Europe/Berlin:20261215T100000', 'DTSTART;VALUE=DATE:20261224').replace('DTEND;TZID=Europe/Berlin:20261215T113000', 'DTEND;VALUE=DATE:20261225')
  const a = readInvitation(allDay, ['erika@example.test'])
  assert.equal(a.allDay, true)
  assert.equal(a.start, '20261224')
  assert.equal(a.end, '20261225')
  assert.equal(readInvitation(invite({ method: 'CANCEL' }), ['erika@example.test']).method, 'CANCEL')
  assert.equal(readInvitation(invite({ extra: ['RRULE:FREQ=WEEKLY;COUNT=4'] }), ['erika@example.test']).recurring, true)
  assert.equal(readInvitation(invite(), ['someone@example.test']).own, null)
  const plain = invite().replace('METHOD:REQUEST\r\n', '')
  assert.equal(readInvitation(plain, ['erika@example.test']).method, 'PUBLISH')
})

test('nothing usable gives null', () => {
  assert.equal(readInvitation('', ['erika@example.test']), null)
  assert.equal(readInvitation('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', ['erika@example.test']), null)
  assert.equal(readInvitation('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:no uid or start\r\nEND:VEVENT\r\nEND:VCALENDAR', ['erika@example.test']), null)
  assert.equal(readInvitation(invite().replace('UID:plan-42@example.test\r\n', ''), ['erika@example.test']), null)
})

test('the stored copy has no METHOD (RFC 4791), keeps the time zone and the event', () => {
  const stored = storableEvent(invite())
  assert.equal(stored.uid, 'plan-42@example.test')
  assert.doesNotMatch(stored.ics, /^METHOD:/m)
  assert.match(stored.ics, /BEGIN:VTIMEZONE[\s\S]*TZID:Europe\/Berlin/)
  assert.match(stored.ics, /SUMMARY:Quarterly planning\\, Q1/)
  assert.equal(storableEvent('nothing'), null)
})

test('withPartstat sets the own answer, drops RSVP and leaves the other attendees alone', () => {
  const ics = withPartstat(invite(), 'erika@example.test', 'ACCEPTED')
  const attendees = props(ics).filter((p) => p.name === 'ATTENDEE')
  assert.equal(attendees[0].params.PARTSTAT, 'ACCEPTED')
  assert.equal(attendees[0].value, 'mailto:max@example.test')
  assert.equal(attendees[1].params.PARTSTAT, 'ACCEPTED')
  assert.equal(attendees[1].params.RSVP, undefined)
  assert.equal(attendees[1].params.CN, 'Erika Muster')
  assert.equal(attendees[1].value, 'mailto:erika@example.test')
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line)
})

test('buildReply: an iTIP REPLY with only the own attendee and the answer, to the organizer', () => {
  const reply = buildReply({ ics: invite(), ownAddress: 'erika@example.test', partstat: 'DECLINED', now: new Date('2026-12-09T08:00:00Z') })
  const cal = props(reply, 'VCALENDAR')
  assert.ok(cal.some((p) => p.name === 'METHOD' && p.value === 'REPLY'))
  const ev = props(reply)
  const get = (n) => ev.filter((p) => p.name === n)
  assert.equal(get('UID')[0].value, 'plan-42@example.test')
  assert.equal(get('SEQUENCE')[0].value, '2')
  assert.equal(get('DTSTAMP')[0].value, '20261209T080000Z')
  assert.equal(get('ORGANIZER')[0].value, 'mailto:max@example.test')
  assert.equal(get('ATTENDEE').length, 1)
  assert.equal(get('ATTENDEE')[0].params.PARTSTAT, 'DECLINED')
  assert.equal(get('ATTENDEE')[0].value, 'mailto:erika@example.test')
  assert.equal(get('SUMMARY')[0].value, 'Quarterly planning\\, Q1')
  assert.match(reply, /BEGIN:VTIMEZONE/)
  const occurrence = buildReply({ ics: invite({ extra: ['RECURRENCE-ID;TZID=Europe/Berlin:20261222T100000'] }), ownAddress: 'erika@example.test', partstat: 'TENTATIVE', now: new Date() })
  assert.equal(props(occurrence).find((p) => p.name === 'RECURRENCE-ID').value, '20261222T100000')
})

test('a mailto with parameters or odd spacing still matches the own address; others never do', () => {
  const ics = invite({ own: 'ERIKA@example.test' })
  assert.equal(readInvitation(ics, ['erika@example.test']).own.address, 'erika@example.test')
  assert.equal(readInvitation(ics, ['rika@example.test']).own, null)
  assert.equal(readInvitation(ics, ['erika@sample.test']).own, null)
})

test('findCalendarPart prefers the inline text/calendar part, then an .ics attachment', () => {
  const ics = invite()
  assert.equal(findCalendarPart({ attachments: [] }), null)
  assert.equal(findCalendarPart({ attachments: [{ contentType: 'text/calendar', content: Buffer.from(ics), contentDisposition: 'inline' }] }), ics)
  assert.equal(findCalendarPart({ attachments: [{ contentType: 'application/octet-stream', filename: 'invite.ICS', content: Buffer.from(ics) }] }), ics)
  assert.equal(findCalendarPart({ attachments: [{ contentType: 'application/ics', filename: 'x', content: Buffer.from(ics) }] }), ics)
  assert.equal(findCalendarPart({ attachments: [{ contentType: 'text/calendar', content: Buffer.alloc(3 * 1024 * 1024, 65) }] }), null)
})

test('hostile input is read in linear time', () => {
  for (const unit of ['ATTENDEE;CN="a";PARTSTAT=X:mailto:a@example.test\r\n', 'BEGIN:VEVENT\r\n', ' x', ';"', 'ORGANIZER:mailto:' ]) {
    const t = linearTime((n) => {
      const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:u\r\nDTSTART:20261215T100000Z\r\n' + unit.repeat(n / 10) + '\r\nEND:VEVENT\r\nEND:VCALENDAR'
      return () => { readInvitation(ics, ['erika@example.test']); buildReply({ ics, ownAddress: 'erika@example.test', partstat: 'ACCEPTED', now: new Date() }) }
    })
    assert.ok(t.ok, `${JSON.stringify(unit)}: ${describeTiming(t)}`)
  }
})

const ME = 'erika@example.test'
const NOW = new Date('2026-12-09T08:00:00Z')

test('storedState reads the calendar copy: href, etag, sequence, stamp and the own answer', () => {
  const copy = withPartstat(storableEvent(invite({ sequence: 1 })).ics, ME, 'TENTATIVE')
  assert.deepEqual(storedState({ href: '/cal/work/plan-42.ics', etag: '"e1"', ics: copy }, ME), { href: '/cal/work/plan-42.ics', etag: '"e1"', sequence: 1, dtstamp: '20261208T090000Z', partstat: 'TENTATIVE' })
  assert.equal(storedState(null, ME), null)
})

test('planAdd puts the event without METHOD, to the existing copy when there is one, keeping an earlier answer', () => {
  const fresh = planAdd({ ics: invite(), ownAddress: ME, stored: null })
  assert.equal(fresh.op, 'put')
  assert.equal(fresh.href, undefined)
  assert.doesNotMatch(fresh.ics, /^METHOD:/m)
  const update = planAdd({ ics: invite({ sequence: 3 }), ownAddress: ME, stored: { href: '/cal/work/x.ics', etag: '', sequence: 2, dtstamp: '', partstat: 'ACCEPTED' } })
  assert.equal(update.href, '/cal/work/x.ics')
  assert.match(update.ics, /SEQUENCE:3/)
  assert.equal(readInvitation(update.ics, [ME]).own.partstat, 'ACCEPTED')
  assert.equal(planAdd({ ics: 'garbage', ownAddress: ME, stored: null }), null)
})

test('planReply: the mail to the organizer and what happens in the calendar for each answer', () => {
  const ics = invite()
  const inv = readInvitation(ics, [ME])
  const accepted = planReply({ inv, ics, ownAddress: ME, partstat: 'ACCEPTED', stored: null, now: NOW })
  assert.deepEqual(accepted.mail.to, ['max@example.test'])
  assert.equal(accepted.mail.subject, 'Accepted: Quarterly planning, Q1')
  assert.equal(accepted.mail.icalEvent.method, 'REPLY')
  assert.match(accepted.mail.icalEvent.content, /PARTSTAT=ACCEPTED/)
  assert.match(accepted.mail.text, /Erika Muster has accepted the invitation/)
  assert.equal(accepted.calendar.op, 'put')
  assert.equal(readInvitation(accepted.calendar.ics, [ME]).own.partstat, 'ACCEPTED')
  const maybe = planReply({ inv, ics, ownAddress: ME, partstat: 'TENTATIVE', stored: { href: '/cal/x.ics', etag: '', sequence: 2, dtstamp: '', partstat: 'NEEDS-ACTION' }, now: NOW })
  assert.equal(maybe.mail.subject, 'Tentative: Quarterly planning, Q1')
  assert.equal(maybe.calendar.href, '/cal/x.ics')
  const declinedStored = planReply({ inv, ics, ownAddress: ME, partstat: 'DECLINED', stored: { href: '/cal/x.ics', etag: '', sequence: 2, dtstamp: '', partstat: 'ACCEPTED' }, now: NOW })
  assert.equal(declinedStored.mail.subject, 'Declined: Quarterly planning, Q1')
  assert.deepEqual(declinedStored.calendar, { op: 'delete', href: '/cal/x.ics' })
  assert.equal(planReply({ inv, ics, ownAddress: ME, partstat: 'DECLINED', stored: null, now: NOW }).calendar, null)
})

test('planReply refuses what cannot be answered', () => {
  const ics = invite()
  const inv = readInvitation(ics, [ME])
  assert.throws(() => planReply({ inv, ics, ownAddress: ME, partstat: 'MAYBE', stored: null, now: NOW }), /partstat/)
  const cancel = invite({ method: 'CANCEL' })
  assert.throws(() => planReply({ inv: readInvitation(cancel, [ME]), ics: cancel, ownAddress: ME, partstat: 'ACCEPTED', stored: null, now: NOW }), /not an invitation/)
  assert.throws(() => planReply({ inv: readInvitation(ics, ['other@example.test']), ics, ownAddress: 'other@example.test', partstat: 'ACCEPTED', stored: null, now: NOW }), /not among the attendees/)
  const noOrganizer = ics.replace(/ORGANIZER[^\r]*\r\n/, '')
  assert.throws(() => planReply({ inv: readInvitation(noOrganizer, [ME]), ics: noOrganizer, ownAddress: ME, partstat: 'ACCEPTED', stored: null, now: NOW }), /organizer/)
})

test('planRemove deletes the stored copy of a cancelled event only', () => {
  const cancel = invite({ method: 'CANCEL' })
  assert.deepEqual(planRemove({ inv: readInvitation(cancel, [ME]), stored: { href: '/cal/x.ics' } }), { op: 'delete', href: '/cal/x.ics' })
  assert.equal(planRemove({ inv: readInvitation(cancel, [ME]), stored: null }), null)
  assert.throws(() => planRemove({ inv: readInvitation(invite(), [ME]), stored: { href: '/cal/x.ics' } }), /not a cancellation/)
})

test('an organizer or attendee that is not a single plain address is not an address: the reply cannot go to several people or be steered', () => {
  const hostile = ['a@example.test,b@example.test', 'a@example.test;b@example.test', '"x" <a@example.test>', 'a b@example.test', 'a@example.test>', '<a@example.test', 'a@@example.test', '@example.test', 'a@', 'a@example.test\\nBcc: c@example.test', 'a'.repeat(300) + '@example.test']
  for (const h of hostile) {
    const ics = invite().replace('ORGANIZER;CN="Max Muster":mailto:max@example.test', `ORGANIZER:mailto:${h}`)
    const inv = readInvitation(ics, ['erika@example.test'])
    assert.equal(inv.organizer, null, h)
    assert.throws(() => planReply({ inv, ics, ownAddress: 'erika@example.test', partstat: 'ACCEPTED', stored: null, now: new Date() }), /organizer/, h)
  }
  const ok = readInvitation(invite(), ['erika@example.test'])
  assert.equal(ok.organizer.address, 'max@example.test')
})

test('the reply subject is one line, whatever the invitation title contains', () => {
  const ics = invite().replace('SUMMARY:Quarterly planning\\, Q1', 'SUMMARY:Plan\\nBcc: evil@example.test\\r\\nX-Evil: 1')
  const inv = readInvitation(ics, ['erika@example.test'])
  const { mail } = planReply({ inv, ics, ownAddress: 'erika@example.test', partstat: 'ACCEPTED', stored: null, now: new Date() })
  assert.doesNotMatch(mail.subject, /[\r\n]/)
  assert.match(mail.subject, /^Accepted: Plan Bcc: evil@example\.test/)
  assert.doesNotMatch(mail.text.split('\n')[0], /[\r\n]/)
})

const vcal = (...parts) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...parts.flat(), 'END:VCALENDAR', ''].join('\r\n')
const vevent = (...lines) => ['BEGIN:VEVENT', 'UID:series-7@example.test', ...lines, 'END:VEVENT']
const PEOPLE = (partstat) => ['ORGANIZER:mailto:max@example.test', `ATTENDEE;CN=Erika Muster;PARTSTAT=${partstat}:mailto:${ME}`]
const BERLIN = (name, day, hour = '10') => `${name};TZID=Europe/Berlin:202612${day}T${hour}0000`

const FORMS = {
  zoned: { zone: TZ, at: (name, day, hour) => BERLIN(name, day, hour), exdate: BERLIN('EXDATE', '22') },
  utc: { zone: [], at: (name, day, hour = '09') => `${name}:202612${day}T${hour}0000Z`, exdate: 'EXDATE:20261222T090000Z' },
  allDay: { zone: [], at: (name, day) => `${name};VALUE=DATE:202612${day}`, exdate: 'EXDATE;VALUE=DATE:20261222' }
}

const series = (f, ...overrides) => vcal(f.zone, vevent(f.at('DTSTART', '15'), 'RRULE:FREQ=WEEKLY;COUNT=3', 'SUMMARY:Weekly', ...PEOPLE('ACCEPTED'), 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT10M', 'END:VALARM'), ...overrides)
const oneDate = (f, { method = 'REQUEST', day = '22', summary = 'Moved' } = {}) =>
  vcal(`METHOD:${method}`, f.zone, vevent(f.at('RECURRENCE-ID', day), f.at('DTSTART', day), 'SEQUENCE:1', `SUMMARY:${summary}`, ...PEOPLE('NEEDS-ACTION')))
const inCalendar = (ics) => storedState({ href: '/cal/work/series.ics', etag: '', ics }, ME)
const shown = (ics) => expandForRange(ics).map((e) => `${e.start.slice(0, 8)} ${e.summary}`).sort()

for (const [name, f] of Object.entries(FORMS)) {
  test(`one date of a stored series (${name}): update and accept merge it, the series stays`, () => {
    const stored = inCalendar(series(f))
    const added = planAdd({ ics: oneDate(f), ownAddress: ME, stored })
    assert.equal(added.op, 'put')
    assert.equal(added.href, '/cal/work/series.ics')
    assert.deepEqual(shown(added.ics), ['20261215 Weekly', '20261222 Moved', '20261229 Weekly'])
    assert.match(added.ics, /RRULE:FREQ=WEEKLY;COUNT=3/)
    assert.match(added.ics, /BEGIN:VALARM[\s\S]*END:VALARM/)
    assert.equal((added.ics.match(/BEGIN:VTIMEZONE/g) || []).length, f.zone.length ? 1 : 0)
    assert.doesNotMatch(added.ics, /^METHOD:/m)
    const invitationIcs = oneDate(f)
    const accepted = planReply({ inv: readInvitation(invitationIcs, [ME]), ics: invitationIcs, ownAddress: ME, partstat: 'TENTATIVE', stored, now: NOW })
    assert.deepEqual(shown(accepted.calendar.ics), ['20261215 Weekly', '20261222 Moved', '20261229 Weekly'])
    assert.match(accepted.calendar.ics, /PARTSTAT=TENTATIVE/)
    assert.match(accepted.calendar.ics, /PARTSTAT=ACCEPTED/)
    const { uid, recurrenceId } = readInvitation(invitationIcs, [ME])
    const found = [{ href: stored.href, ics: accepted.calendar.ics }]
    const occurrence = findByUid(found, uid, ME, recurrenceId)
    assert.equal(occurrence.sequence, 1)
    assert.equal(occurrence.partstat, 'TENTATIVE')
    assert.equal(occurrence.ics, accepted.calendar.ics)
    assert.equal(findByUid(found, uid, ME).partstat, 'ACCEPTED')
  })

  test(`one date of a stored series (${name}): cancel and decline take out that date only`, () => {
    const stored = inCalendar(series(f))
    const cancel = oneDate(f, { method: 'CANCEL' })
    const removed = planRemove({ inv: readInvitation(cancel, [ME]), stored })
    assert.equal(removed.op, 'put')
    assert.equal(removed.href, '/cal/work/series.ics')
    assert.ok(unfoldLines(removed.ics).includes(f.exdate), removed.ics)
    assert.deepEqual(shown(removed.ics), ['20261215 Weekly', '20261229 Weekly'])
    assert.equal(planRemove({ inv: readInvitation(cancel, [ME]), stored: inCalendar(removed.ics) }), null)
    const request = oneDate(f)
    const declined = planReply({ inv: readInvitation(request, [ME]), ics: request, ownAddress: ME, partstat: 'DECLINED', stored, now: NOW })
    assert.equal(declined.calendar.op, 'put')
    assert.deepEqual(shown(declined.calendar.ics), ['20261215 Weekly', '20261229 Weekly'])
  })
}

test('an existing override for the same date is replaced or dropped, the others stay', () => {
  const f = FORMS.zoned
  const override = (day, summary, partstat) => vevent(f.at('RECURRENCE-ID', day), f.at('DTSTART', day, '14'), `SUMMARY:${summary}`, ...PEOPLE(partstat))
  const stored = inCalendar(series(f, override('22', 'Old', 'TENTATIVE'), override('29', 'Other', 'ACCEPTED')))
  const added = planAdd({ ics: oneDate(f), ownAddress: ME, stored })
  assert.deepEqual(shown(added.ics), ['20261215 Weekly', '20261222 Moved', '20261229 Other'])
  assert.equal((added.ics.match(/BEGIN:VEVENT/g) || []).length, 3)
  const moved = added.ics.slice(added.ics.lastIndexOf('BEGIN:VEVENT'))
  assert.equal(readInvitation(vcal(unfoldLines(moved).slice(0, -2)), [ME]).own.partstat, 'TENTATIVE')
  const removed = planRemove({ inv: readInvitation(oneDate(f, { method: 'CANCEL' }), [ME]), stored })
  assert.deepEqual(shown(removed.ics), ['20261215 Weekly', '20261229 Other'])
  assert.equal((removed.ics.match(/BEGIN:VEVENT/g) || []).length, 2)
})

test('a date written in UTC finds the series kept in a time zone, and accepting it again lifts the exclusion', () => {
  const stored = inCalendar(series(FORMS.zoned))
  const removed = planRemove({ inv: readInvitation(oneDate(FORMS.utc, { method: 'CANCEL' }), [ME]), stored })
  assert.ok(unfoldLines(removed.ics).includes(FORMS.zoned.exdate), removed.ics)
  const again = planAdd({ ics: oneDate(FORMS.zoned), ownAddress: ME, stored: inCalendar(removed.ics) })
  assert.doesNotMatch(again.ics, /EXDATE/)
  assert.deepEqual(shown(again.ics), ['20261215 Weekly', '20261222 Moved', '20261229 Weekly'])
})

test('a stored object with only overrides: a date is added, dropped, and the object deleted with its last date', () => {
  const f = FORMS.zoned
  const stored = inCalendar(vcal(f.zone, vevent(f.at('RECURRENCE-ID', '29'), f.at('DTSTART', '29'), 'SUMMARY:Other', ...PEOPLE('ACCEPTED'))))
  const added = planAdd({ ics: oneDate(f), ownAddress: ME, stored })
  assert.deepEqual(shown(added.ics), ['20261222 Moved', '20261229 Other'])
  const cancel = readInvitation(oneDate(f, { method: 'CANCEL' }), [ME])
  assert.equal(planRemove({ inv: cancel, stored }), null)
  assert.deepEqual(shown(planRemove({ inv: cancel, stored: inCalendar(added.ics) }).ics), ['20261229 Other'])
  const last = readInvitation(oneDate(f, { method: 'CANCEL', day: '29' }), [ME])
  assert.deepEqual(planRemove({ inv: last, stored }), { op: 'delete', href: '/cal/work/series.ics' })
})

test('a cancellation of the whole series still deletes it', () => {
  const cancel = vcal('METHOD:CANCEL', vevent(FORMS.utc.at('DTSTART', '15'), 'RRULE:FREQ=WEEKLY;COUNT=3'))
  assert.deepEqual(planRemove({ inv: readInvitation(cancel, [ME]), stored: inCalendar(series(FORMS.utc)) }), { op: 'delete', href: '/cal/work/series.ics' })
})

const conflict = (ics, storedIcs, sender = 'max@example.test') => {
  const inv = readInvitation(ics, [ME])
  const stored = storedState({ href: '/cal/x.ics', etag: '', ics: storedIcs }, ME, inv.recurrenceId)
  return describeStored({ inv, ics, stored, ownAddress: ME, sender }).conflict
}

test('describeStored: an update or cancellation by the same organizer is no conflict', () => {
  const copy = storableEvent(invite({ sequence: 1 })).ics
  assert.equal(conflict(invite({ sequence: 2, extra: ['DESCRIPTION:New link'] }), copy), '')
  assert.equal(conflict(invite({ sequence: 2, method: 'CANCEL' }), copy, 'MAX@example.test'), '')
  assert.equal(describeStored({ inv: null, stored: null }), null)
})

test('describeStored: another organizer, another sender or an older mail that would change the event is a conflict', () => {
  const copy = storableEvent(invite({ sequence: 2 })).ics
  const foreign = invite({ sequence: 9 }).replace('mailto:max@example.test', 'mailto:eve@example.test')
  assert.equal(conflict(foreign, copy, 'eve@example.test'), 'organizer')
  assert.equal(conflict(invite().replace(/^ORGANIZER.*\r\n/m, ''), copy), 'organizer')
  assert.equal(conflict(invite({ sequence: 9, extra: ['URL:https://eve.example.test'] }), copy, 'eve@example.test'), 'sender')
  assert.equal(conflict(invite({ sequence: 9, method: 'CANCEL' }), copy, 'eve@example.test'), 'sender')
  assert.equal(conflict(invite({ sequence: 1, extra: ['DESCRIPTION:Old'] }), copy), 'older')
  assert.equal(conflict(invite({ sequence: 1, method: 'CANCEL' }), copy), 'older')
})

test('describeStored: answering the event that is already stored asks nothing, also when a delegate sent the mail', () => {
  const copy = withPartstat(storableEvent(invite()).ics, ME, 'ACCEPTED')
  assert.equal(conflict(invite(), copy, 'office@example.test'), '')
})

test('describeStored: an event without any organizer is replaced only after a question', () => {
  const plain = (extra = []) => invite({ method: 'PUBLISH', extra }).replace(/^ORGANIZER.*\r\n/m, '')
  assert.equal(conflict(plain(['DESCRIPTION:Changed']), plain()), 'organizer')
  assert.equal(conflict(plain(), plain()), '')
})

test('one date is compared with the stored copy of that date, not with the series', () => {
  const f = FORMS.utc
  const update = oneDate(f)
  assert.equal(conflict(update, series(f)), '')
  const merged = planAdd({ ics: update, ownAddress: ME, stored: inCalendar(series(f)) }).ics
  const state = storedState({ href: '/x', etag: '', ics: merged }, ME, readInvitation(update, [ME]).recurrenceId)
  assert.equal(state.sequence, 1)
  assert.equal(conflict(update.replace('SEQUENCE:1', 'SEQUENCE:0').replace('SUMMARY:Moved', 'SUMMARY:Old'), merged), 'older')
})

const withUid = (uid, method = 'REQUEST') => [
  'BEGIN:VCALENDAR', 'VERSION:2.0', `METHOD:${method}`, 'BEGIN:VEVENT', `UID:${uid}`, 'SEQUENCE:0', 'DTSTAMP:20261208T090000Z',
  'DTSTART:20261215T090000Z', 'SUMMARY:Planning', 'ORGANIZER:mailto:organizer@example.test',
  'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:erika@example.test', 'END:VEVENT', 'END:VCALENDAR', ''
].join('\r\n')

test('an event is found by its UID however the server writes it', () => {
  for (const [written, server] of [['a;b', 'a\\;b'], ['a,b', 'a\\,b'], ['a\\,b', 'a\\,b'], ['a\\b', 'a\\\\b']]) {
    const blocks = [{ href: '/cal/other.ics', etag: 'e0', ics: withUid(`${server}c`) }, { href: '/cal/own.ics', etag: 'e1', ics: withUid(server) }]
    const stored = findByUid(blocks, written, 'erika@example.test', '')
    assert.equal(stored?.href, '/cal/own.ics', written)
    const ics = withUid(written)
    const inv = readInvitation(ics, ['erika@example.test'])
    assert.equal(describeStored({ inv, ics, stored, ownAddress: 'erika@example.test', sender: 'other@example.test' }).conflict, '', written)
  }
})

test('a change to an event the server holds with an unescaped UID keeps that form', () => {
  for (const [server, written] of [['a,b', 'a,b'], ['a;b', 'a\\;b'], ['a\\b', 'a\\b']]) {
    const stored = findByUid([{ href: '/cal/own.ics', etag: 'e1', ics: withUid(server) }], written, 'erika@example.test', '')
    const plan = planAdd({ ics: withUid(written).replace('SEQUENCE:0', 'SEQUENCE:1'), ownAddress: 'erika@example.test', stored })
    assert.ok(plan.ics.includes(`UID:${server}\r\n`), plan.ics)
  }
})

test('a new event is stored with its UID escaped', () => {
  const plan = planAdd({ ics: withUid('a,b'), ownAddress: 'erika@example.test', stored: null })
  assert.ok(plan.ics.includes('UID:a\\,b\r\n'))
})

test('removing a nested alarm changes the calendar copy', () => {
  const alarm = ['BEGIN:VALARM', 'TRIGGER:-PT15M', 'ACTION:DISPLAY', 'DESCRIPTION:Call', 'END:VALARM']
  const copy = storableEvent(invite({ sequence: 2, extra: alarm })).ics
  assert.equal(conflict(invite({ sequence: 1 }), copy), 'older')
  assert.equal(conflict(invite(), copy, 'delegate@example.test'), 'sender')
  assert.equal(conflict(invite({ extra: alarm }), copy, 'delegate@example.test'), '')
})
