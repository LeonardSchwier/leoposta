import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { findMailEvents } from './mailEvents.js'
import { buildReply, readInvitation } from './invitation.js'

const data = JSON.parse(readFileSync(new URL('../../docs/contracts/mail-calendar.json', import.meta.url), 'utf8'))
const { invite, guest, organizer, sent } = data
const lines = ics => ics.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)

test('the mail calendar fixture defines one attendee and the same three answers on both platforms', () => {
  assert.equal(data.version, 1)
  assert.deepEqual(invite.answers, ['ACCEPTED', 'TENTATIVE', 'DECLINED'])
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', 'METHOD:REQUEST', 'BEGIN:VEVENT',
    'UID:' + invite.uid, 'DTSTAMP:' + invite.stamp, 'SEQUENCE:' + invite.sequence,
    'SUMMARY:' + invite.summary, 'LOCATION:' + invite.location, 'URL:' + invite.join,
    'DTSTART:' + invite.start, 'DTEND:' + invite.end, 'ORGANIZER:mailto:' + organizer,
    'ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:' + guest, 'ATTENDEE:mailto:another@example.test',
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n')
  const invitation = readInvitation(ics, [guest])
  assert.equal(invitation.uid, invite.uid)
  assert.equal(invitation.start, invite.start)
  assert.equal(invitation.end, invite.end)
  assert.equal(invitation.organizer.address, organizer)
  assert.equal(invitation.own.address, guest)
  for (const partstat of invite.answers) {
    const reply = lines(buildReply({ ics, ownAddress: guest, partstat, now: new Date(sent) }))
    for (const item of ['METHOD:REPLY', 'UID:' + invite.uid, 'SEQUENCE:' + invite.sequence,
      'ORGANIZER:mailto:' + organizer, 'DTSTAMP:' + invite.stamp]) assert.ok(reply.includes(item), item)
    const attendee = reply.filter(line => /^ATTENDEE[:;]/i.test(line))
    assert.equal(attendee.length, 1)
    assert.ok(attendee[0].includes('PARTSTAT=' + partstat))
    assert.ok(attendee[0].endsWith(':mailto:' + guest))
    assert.ok(!attendee[0].includes('RSVP'))
  }
})

for (const example of data.examples) {
  test('shared mail calendar suggestion ' + example.key, () => {
    const result = findMailEvents({
      html: example.html, text: example.text, subject: example.subject, messageDate: sent,
      messageId: example.id, sender: organizer, bulk: !!example.bulk,
    })
    assert.deepEqual(result.map(event => {
      const row = lines(event.ics)
      assert.ok(row.includes('UID:' + event.uid))
      assert.ok(row.includes('DTSTART:' + event.start))
      const end = row.filter(line => line.startsWith('DTEND:'))
      assert.equal(end.length, 1)
      return { title: event.title, start: event.start, end: end[0].slice(6), uid: event.uid }
    }), example.expected)
  })
}
