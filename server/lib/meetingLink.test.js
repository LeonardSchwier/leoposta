import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findMeeting } from './meetingLink.js'
import { expandForRange } from './ics.js'
import { readInvitation } from './invitation.js'
import { linearTime, describeTiming } from '../testing/linearTime.js'

const found = (text) => findMeeting([text])

test('each service is recognised by its own host and path', () => {
  const cases = [
    ['https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=%7b%7d', 'Teams'],
    ['https://teams.microsoft.com/meet/1234567890?p=abc', 'Teams'],
    ['https://teams.live.com/meet/9312345', 'Teams'],
    ['https://zoom.us/j/123456789?pwd=abc', 'Zoom'],
    ['https://acme.zoom.us/my/erika', 'Zoom'],
    ['https://meet.google.com/abc-defg-hij', 'Google Meet'],
    ['https://acme.webex.com/meet/erika', 'Webex'],
    ['https://acme.webex.com/acme/j.php?MTID=m123', 'Webex'],
    ['https://meet.jit.si/MusterRoom', 'Jitsi'],
    ['https://cloud.example.test/call/a1b2c3d4', 'Nextcloud Talk'],
    ['https://cloud.example.test/index.php/call/a1b2c3d4', 'Nextcloud Talk'],
  ]
  for (const [url, service] of cases) assert.deepEqual(found(url), { url, service, host: new URL(url).host }, url)
})

test('lookalike hosts, other paths, plain http and hidden targets are not offered', () => {
  for (const url of [
    'https://zoom.us.example.test/j/1', 'https://examplezoom.us/j/1', 'https://zoom.us/pricing',
    'https://teams.microsoft.com/downloads', 'https://meet.google.com/', 'https://webex.com.example.test/meet/x',
    'http://zoom.us/j/123', 'https://zoom.us@example.test/j/123', 'https://erika:@zoom.us/j/123',
    'https://zoom.us:8443/j/123', 'https://meet.jit.si/', 'https://example.test/call/', 'javascript:alert(1)',
  ]) assert.equal(found(url), null, url)
})

test('the link is taken out of surrounding text, and the first field that has one wins', () => {
  assert.equal(found('Join here: <https://zoom.us/j/123>.').url, 'https://zoom.us/j/123')
  assert.equal(found('(https://zoom.us/j/123), see you').url, 'https://zoom.us/j/123')
  assert.equal(findMeeting(['Room 4', 'Help: https://example.test/help https://meet.google.com/abc-defg-hij']).service, 'Google Meet')
  assert.equal(findMeeting(['https://zoom.us/j/1', 'https://meet.google.com/abc-defg-hij']).service, 'Zoom')
  assert.equal(findMeeting(['', undefined]), null)
})

test('a huge description is searched in linear time', () => {
  const timing = linearTime((n) => {
    const text = 'https://a.'.repeat(n / 10) + ').'.repeat(n)
    return () => findMeeting([text])
  })
  assert.ok(timing.ok, describeTiming(timing))
})

const calendar = (...lines) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:m1@example.test', 'DTSTAMP:20260101T000000Z', 'DTSTART:20260110T090000Z', ...lines, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')

test('events and invitations carry the meeting from conference properties, location or description', () => {
  for (const line of [
    'LOCATION:https://zoom.us/j/1',
    'DESCRIPTION:Agenda\\nhttps://zoom.us/j/1\\nBye',
    'URL:https://zoom.us/j/1',
    'X-GOOGLE-CONFERENCE:https://zoom.us/j/1',
    'X-MICROSOFT-SKYPETEAMSMEETINGURL:https://zoom.us/j/1',
    'CONFERENCE;VALUE=URI:https://zoom.us/j/1',
  ]) {
    assert.equal(expandForRange(calendar(line))[0].meeting?.url, 'https://zoom.us/j/1', line)
    assert.equal(readInvitation(calendar(line), []).meeting?.url, 'https://zoom.us/j/1', line)
  }
  assert.equal('meeting' in expandForRange(calendar('LOCATION:Room 4'))[0], false)
  assert.equal('meeting' in readInvitation(calendar('LOCATION:Room 4'), []), false)
})

test('the current link forms of each service are recognised', () => {
  for (const [url, service] of [
    ['https://teams.cloud.microsoft/meet/123?p=a', 'Teams'],
    ['https://teams.microsoft.us/l/meetup-join/19%3ax/0', 'Teams'],
    ['https://gov.teams.microsoft.us/l/meetup-join/19%3ax/0', 'Teams'],
    ['https://zoom.us/wc/join/123', 'Zoom'],
    ['https://zoom.us/wc/123/join', 'Zoom'],
    ['https://zoom.us/meeting/register/abc', 'Zoom'],
    ['https://zoom.us/webinar/register/WN_abc', 'Zoom'],
    ['https://acme.webex.com/m/0a1b2c3d', 'Webex'],
    ['https://cloud.example.test/call/a1b2c3d4/', 'Nextcloud Talk'],
    ['https://example.test/nextcloud/index.php/call/a1b2c3d4', 'Nextcloud Talk'],
  ]) assert.equal(found(url)?.service, service, url)
})

test('a named service wins over a path that only looks like Nextcloud Talk', () => {
  assert.equal(findMeeting(['https://example.test/call/discovery', 'https://zoom.us/j/1']).service, 'Zoom')
  assert.equal(findMeeting(['https://example.test/book/a/call/discovery']), null)
  assert.equal(found('https://help.webex.com/article/join/abc'), null)
})

test('escaped ampersands from HTML are restored, and an oversized link is left alone', () => {
  assert.equal(found('https://zoom.us/j/1?a=1&amp;pwd=2').url, 'https://zoom.us/j/1?a=1&pwd=2')
  assert.equal(found(`https://zoom.us/j/1?x=${'a'.repeat(5000)}`), null)
  assert.equal(findMeeting([`${' '.repeat(99_980)}https://zoom.us/j/123456789012345`]), null)
})

test('hostile events stay cheap: long international hosts, many links, many occurrences', () => {
  const host = `https://${'ü'.repeat(99_000)}/x`
  const many = 'https://xn--ü.test/a '.repeat(4000)
  const started = process.cpuUsage()
  findMeeting([host, many, ...Array(500).fill(many)])
  expandForRange(calendar('RRULE:FREQ=DAILY;COUNT=365', `DESCRIPTION:${many}`))
  const used = process.cpuUsage(started)
  assert.ok((used.user + used.system) / 1000 < 1500, `${(used.user + used.system) / 1000} ms`)
})

test('structured conference destinations retain punctuation while prose is trimmed', () => {
  const room = 'https://meet.jit.si/Planning!'
  for (const name of ['CONFERENCE;VALUE=URI', 'URL', 'X-GOOGLE-CONFERENCE']) {
    const event = calendar(name + ':' + room)
    assert.equal(readInvitation(event, []).meeting?.url, room)
    assert.equal(expandForRange(event)[0].meeting?.url, room)
  }
  assert.equal(found('Join ' + room)?.url, room.slice(0, -1))
})
