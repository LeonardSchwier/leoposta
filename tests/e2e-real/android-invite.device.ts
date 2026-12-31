import { test as base, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { simpleParser } from 'mailparser'
import { cleanupInvite, deviceTimeout, requireDeviceStack, runDevice, stopTestApp } from './android-device'
import { observeDav } from './android-dav-observer'
import { DAV_PORT, IMAP_PORT, SMTP_PORT, Mailbox, smtpLog } from './fixtures'
import { appendRaw, rawMessage } from './helpers-reading'
import { addrs } from './helpers-sending'
import { Dav } from './dav'

type Example = {
  key: string, subject: string, id: string, text: string, html?: string,
  expected: { title: string, uid: string, start: string, end: string }[]
}
const shared = JSON.parse(readFileSync('docs/contracts/mail-calendar.json', 'utf8'))
const { invite } = shared
const sent = new Date(shared.sent)
const examples = (shared.examples as Example[]).filter(row => row.expected.length)
const unfold = (value: string) => value.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)

function setup(interrupted = false) {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const account = new Mailbox('calendar-' + run + '@example.test')
  const host = new Mailbox((interrupted ? 'dropped-once-' : 'host-') + run + '@example.test')
  const dav = new Dav('calendar-' + run)
  const observe = observeDav()
  const deliveries = () => smtpLog().filter(mail => mail.from === account.email)
  const launch = async (phase: string) => {
    const output = await runDevice({
      name: 'InviteDeviceTest', port: 'tcp:19983', provider: IMAP_PORT, certificate: 'inviteCert',
      disconnectMailOn: phase === 'answers' ? 'Disconnect invitation IMAP ' + run : undefined,
      dav: { port: 'tcp:19982', provider: DAV_PORT }, smtp: { port: 'tcp:19469', provider: SMTP_PORT },
      observe, args: ['-e', 'inviteRun', run, '-e', 'invitePin', pin, '-e', 'invitePhase', phase]
    })
    const marker = new RegExp('^Verified invitation ' + phase + ' pid=([1-9][0-9]*) ' + run + '$', 'gm')
    const matches = [...output.replaceAll('\r', '').matchAll(marker)]
    expect(matches).toHaveLength(1)
    return { pid: matches[0][1], output }
  }
  function invitation(subject: string, type = 'REQUEST', extra: string[] = [], changed = false) {
    const cal = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', 'METHOD:' + type, 'BEGIN:VEVENT',
      'UID:' + invite.uid, 'DTSTAMP:' + invite.stamp, 'SEQUENCE:' + (changed ? invite.sequence + 1 : invite.sequence),
      'SUMMARY:' + (changed ? 'Changed planning' : invite.summary), 'LOCATION:' + invite.location, 'URL:' + invite.join,
      'DTSTART:' + invite.start, 'DTEND:' + invite.end, 'ORGANIZER:mailto:' + host.email,
      'ATTENDEE;RSVP=TRUE:mailto:' + account.email, 'ATTENDEE:mailto:another@example.test',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'DESCRIPTION:Private',
      'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', ''
    ].join('\r\n')
    const body = ['--fixture', 'Content-Type: text/plain; charset=UTF-8', '', 'Meeting body',
      '--fixture', 'Content-Type: text/calendar; charset=UTF-8; method=' + type,
      ...(type === 'PUBLISH' ? ['Content-Disposition: attachment; filename=event.ics'] : []),
      '', cal, '--fixture--', ''].join('\r\n')
    return rawMessage({ self: account.email, subject, from: host.email, date: sent, body,
      headers: ['Content-Type: multipart/alternative; boundary=fixture', 'Reply-To: unrelated@example.test', ...extra] })
  }
  function date(sample: Example, subject = sample.subject, headers: string[] = []) {
    return rawMessage({ self: account.email, subject, from: host.email, date: sent, messageId: sample.id,
      body: sample.html ?? sample.text,
      headers: [...headers, 'Content-Type: text/' + (sample.html ? 'html' : 'plain') + '; charset=utf-8'] })
  }
  async function replies(answers: string[]) {
    const sentMail = await account.messages('Sent')
    const received = await host.messages('INBOX')
    const envelopes = deliveries()
    expect(envelopes).toHaveLength(answers.length)
    expect(received).toHaveLength(answers.length)
    expect(sentMail).toHaveLength(interrupted ? 0 : answers.length)
    const ids: string[] = []
    for (const [i, answer] of answers.entries()) {
      expect(envelopes[i].to).toEqual([host.email])
      const sources = [envelopes[i].raw, received[i].source ?? '']
      if (!interrupted) {
        expect(sentMail[i].flags).toContain('\\Seen')
        sources.push(sentMail[i].source ?? '')
      }
      const messageIds = new Set<string>()
      for (const source of sources) {
        const mail = await simpleParser(source)
        expect(addrs(mail.to)).toEqual([host.email])
        expect(addrs(mail.from)).toEqual([account.email])
        expect(addrs(mail.cc)).toEqual([])
        expect(mail.headers.has('bcc')).toBe(false)
        expect(mail.messageId).toBeTruthy()
        messageIds.add(mail.messageId!)
        const parts = mail.attachments.filter(part => part.contentType === 'text/calendar')
        expect(parts).toHaveLength(1)
        const lines = unfold(parts[0].content.toString('utf8'))
        expect(lines).toEqual(expect.arrayContaining(['METHOD:REPLY', 'UID:' + invite.uid,
          'SEQUENCE:' + invite.sequence, 'ORGANIZER:mailto:' + host.email]))
        expect(lines.filter(line => line.startsWith('ATTENDEE'))).toEqual(['ATTENDEE;PARTSTAT=' + answer + ':mailto:' + account.email])
        expect(lines.join('\n')).not.toMatch(/RSVP|VALARM|another@|Private/)
      }
      expect(messageIds.size).toBe(1)
      ids.push([...messageIds][0])
    }
    expect(new Set(ids).size).toBe(answers.length)
    return ids
  }
  return { run, dav, account, launch, date, observe, invitation, replies, deliveries }
}

const test = base.extend<{ uncertain: ReturnType<typeof setup> }>({
  uncertain: [async ({}, use) => {
    const fixture = setup(true)
    try { await use(fixture) } finally { await cleanupInvite(fixture.run) }
  }, { timeout: 300_000 }]
})

test('Android accepts, changes to maybe and declines a meeting with three exact replies and confirmed calendar removal and blocks another reply when IMAP is down', async () => {
  const { dav, account, launch, observe, invitation, replies, run } = setup()
  const calendar = await dav.mkcalendar('default', 'Default')
  await appendRaw(account, 'INBOX', [invitation('Meeting request')])
  const result = await launch('answers')
  expect(result.output).toContain('Three distinct replies and personal copy checked ' + run)
  expect(result.output).toContain('Invitation offline actions stopped ' + run)
  expect(await dav.list(calendar)).toEqual({})
  observe.lifecycle(calendar)
  await replies(invite.answers)
})

test('Android adds a German date, an English date and a structured booking only after confirmation', async () => {
  const { account, dav, launch, date, observe, run, deliveries } = setup()
  const calendar = await dav.mkcalendar('default', 'Default')
  expect(examples.map(row => row.key)).toEqual(['de', 'en', 'booking'])
  await appendRaw(account, 'INBOX', examples.map(row => date(row)))
  const result = await launch('suggestions')
  expect(result.output).toContain('Three appointment types saved once ' + run)
  const rows = Object.entries(await dav.list(calendar))
  expect(rows).toHaveLength(examples.length)
  const paths = examples.map(sample => {
    const [expected] = sample.expected
    const row = rows.find(([, body]) => unfold(body).includes('UID:' + expected.uid))
    if (!row) throw Error('Missing calendar event for ' + sample.key)
    expect(unfold(row[1])).toEqual(expect.arrayContaining([
      'SUMMARY:' + expected.title, 'DTSTART:' + expected.start, 'DTEND:' + expected.end]))
    expect(row[1]).not.toMatch(/ATTENDEE|METHOD:|ORGANIZER|application\/ld/)
    return { path: row[0], create: true }
  })
  observe.sequence(paths)
  expect(deliveries()).toEqual([])
})

test('Android excludes Junk and failed senders, revokes a preview on lock and confirms meeting links in mail and calendar', async () => {
  const { dav, account, launch, observe, invitation, date, deliveries, run } = setup()
  const calendar = await dav.mkcalendar('default', 'Default')
  const blocked = ['Authentication-Results: mx.example.test; dmarc=fail']
  await appendRaw(account, 'INBOX', [date(examples[2], 'Refused sender', blocked),
    invitation('Blocked meeting', 'REQUEST', blocked), invitation('Calendar file', 'PUBLISH')])
  await appendRaw(account, 'Junk', [date(examples[2], 'Junk offer')])
  const result = await launch('guard')
  expect(result.output).toContain('Blocked invitations lock cancellation and join prompts checked ' + run)
  const rows = Object.entries(await dav.list(calendar))
  expect(rows).toHaveLength(1)
  expect(unfold(rows[0][1])).toEqual(expect.arrayContaining(['UID:' + invite.uid, 'URL:' + invite.join]))
  expect(rows[0][1]).not.toMatch(/ORGANIZER|METHOD:|ATTENDEE|VALARM/)
  expect((await account.messages('Junk'))[0].flags).toContain('\\Seen')
  observe.sequence([{ path: rows[0][0], create: true }])
  expect(deliveries()).toEqual([])
})

test('Android keeps a reply blocked across a process restart after a missing SMTP acknowledgement', async ({ uncertain }) => {
  test.setTimeout(deviceTimeout(2_400_000))
  const { launch, invitation, account, replies, observe } = uncertain
  await appendRaw(account, 'INBOX', [invitation('Uncertain reply')])
  const first = await launch('submit')
  const received = await replies(['TENTATIVE'])
  await stopTestApp()
  await appendRaw(account, 'INBOX', [invitation('Changed request', 'REQUEST', [], true)])
  const second = await launch('resume')
  expect(second.pid).not.toBe(first.pid)
  expect(await replies(['TENTATIVE'])).toEqual(received)
  observe.verify()
})
