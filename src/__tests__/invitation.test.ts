import { describe, it, expect } from 'vitest'
import { invitationView, pickCollection, formatWhen, type Invitation, type StoredCopy } from '../lib/invitation'

const inv = (over: Partial<Invitation> = {}): Invitation => ({
  method: 'REQUEST', uid: 'u1', sequence: 1, dtstamp: '20261208T090000Z', summary: 'Planning', location: '', start: '20261215T090000Z', end: '20261215T100000Z',
  allDay: false, recurring: false, recurrenceId: '', organizer: { address: 'max@example.test', name: 'Max' },
  attendees: [], own: { address: 'erika@example.test', partstat: 'NEEDS-ACTION' }, ...over
})
const stored = (over: Partial<StoredCopy> = {}): StoredCopy => ({ href: '/cal/u1.ics', etag: '', sequence: 1, dtstamp: '20261208T090000Z', partstat: 'NEEDS-ACTION', ...over })

describe('invitationView', () => {
  it('a new invitation: not in the calendar, can be answered and added', () => {
    expect(invitationView(inv(), null, true)).toEqual({ status: 'Not in your calendar', answer: true, chosen: null, add: 'Add to Calendar', remove: false, needsSetup: false })
  })
  it('in the calendar with an answer: the answer shows and no add button', () => {
    expect(invitationView(inv(), stored({ partstat: 'ACCEPTED' }), true)).toMatchObject({ status: 'You accepted', chosen: 'ACCEPTED', add: null })
    expect(invitationView(inv(), stored({ partstat: 'TENTATIVE' }), true)).toMatchObject({ status: 'You tentatively accepted', chosen: 'TENTATIVE' })
    expect(invitationView(inv(), stored(), true)).toMatchObject({ status: 'In your calendar', chosen: null, add: null })
  })
  it('a newer version offers an update: higher SEQUENCE, or the same with a later stamp', () => {
    expect(invitationView(inv({ sequence: 2 }), stored({ partstat: 'ACCEPTED' }), true)).toMatchObject({ status: 'Newer than your calendar copy', add: 'Update in Calendar', chosen: 'ACCEPTED' })
    expect(invitationView(inv({ dtstamp: '20261209T090000Z' }), stored(), true)).toMatchObject({ add: 'Update in Calendar' })
    expect(invitationView(inv({ sequence: 0 }), stored(), true)).toMatchObject({ add: null, status: 'In your calendar' })
  })
  it('a cancellation removes the copy, or says there is none', () => {
    expect(invitationView(inv({ method: 'CANCEL' }), stored(), true)).toEqual({ status: 'This event was cancelled', answer: false, chosen: null, add: null, remove: true, needsSetup: false })
    expect(invitationView(inv({ method: 'CANCEL' }), null, true)).toMatchObject({ status: 'This event was cancelled', remove: false })
  })
  it('only a REQUEST to one of the attendees can be answered; a published event can only be added', () => {
    expect(invitationView(inv({ own: null }), null, true).answer).toBe(false)
    expect(invitationView(inv({ method: 'PUBLISH' }), null, true)).toMatchObject({ answer: false, add: 'Add to Calendar' })
    expect(invitationView(inv({ organizer: null }), null, true).answer).toBe(false)
  })
  it('without CalDAV the add buttons give way to a hint, answering still works', () => {
    expect(invitationView(inv(), null, false)).toMatchObject({ add: null, needsSetup: true, answer: true, status: '' })
  })
})

describe('pickCollection', () => {
  const list = [{ uri: '/cal/a/' }, { uri: '/cal/b/' }]
  it('the default when it exists, else the fallback, else the first', () => {
    expect(pickCollection(list, '/cal/b/')).toBe('/cal/b/')
    expect(pickCollection(list, '/cal/gone/', '/cal/a/')).toBe('/cal/a/')
    expect(pickCollection(list, undefined, '/cal/gone/')).toBe('/cal/a/')
    expect(pickCollection([], '/cal/b/')).toBe('')
  })
})

describe('formatWhen', () => {
  it('shows the day and time range in the given time zone, or the days of an all-day event', () => {
    expect(formatWhen(inv(), 'en-GB', 'Europe/Berlin')).toBe('Tue, 15 Dec 2026, 10:00 – 11:00')
    expect(formatWhen(inv({ allDay: true, start: '20261224', end: '20261225' }), 'en-GB', 'Europe/Berlin')).toBe('Thu, 24 Dec 2026, all day')
    expect(formatWhen(inv({ allDay: true, start: '20261224', end: '20261227' }), 'en-GB', 'Europe/Berlin')).toBe('Thu, 24 Dec 2026 – Sat, 26 Dec 2026, all day')
    expect(formatWhen(inv({ end: '20261216T100000Z' }), 'en-GB', 'Europe/Berlin')).toBe('Tue, 15 Dec 2026, 10:00 – Wed, 16 Dec 2026, 11:00')
    expect(formatWhen(inv({ end: '' }), 'en-GB', 'Europe/Berlin')).toBe('Tue, 15 Dec 2026, 10:00')
  })
})
