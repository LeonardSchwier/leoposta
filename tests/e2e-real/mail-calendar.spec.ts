import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test, expect } from './fixtures'
import { Dav } from './dav'
import { appendRaw, openMessage, rawMessage } from './helpers-reading'
import { addrs, newRecipient, unique, waitParsed } from './helpers-sending'
import { openMailbox, openRow } from './helpers-actions'

type Example = {
  key: string
  subject: string
  text: string
  html?: string
  id: string
  bulk?: boolean
  expected: { title: string; uid: string; start: string; end: string }[]
}

const { invite, examples, sent, organizer } = JSON.parse(readFileSync(resolve('docs/contracts/mail-calendar.json'), 'utf8'))
const samples: Example[] = examples
const unfold = (value: string) => value.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)
const stored = async (dav: Dav, calendar: string) => Object.values(await dav.list(calendar)).map(unfold)

test.use({ timezoneId: 'Europe/Berlin' })

test('calendar.invitation-add and calendar.join-invitation with calendar.invitation-accept, calendar.invitation-maybe, calendar.invitation-decline and calendar.invitation-reply', async ({ app, user, mailbox }) => {
  const dav = new Dav(user)
  const calendar = await dav.mkcalendar('personal', 'Personal')
  const host = await newRecipient('host')
  const subject = unique('Schedule')
  const body = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', 'METHOD:REQUEST', 'BEGIN:VEVENT',
    'UID:' + invite.uid, 'DTSTAMP:' + invite.stamp, 'SEQUENCE:' + invite.sequence,
    'SUMMARY:' + invite.summary, 'LOCATION:' + invite.location, 'URL:' + invite.join,
    'DTSTART:' + invite.start, 'DTEND:' + invite.end, 'ORGANIZER:mailto:' + host.email,
    'ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:' + user, 'ATTENDEE:mailto:another@example.test',
    'END:VEVENT', 'END:VCALENDAR', ''
  ].join('\r\n')
  await appendRaw(mailbox, 'INBOX', [rawMessage({
    self: user, subject, from: host.email, date: new Date(sent), body,
    headers: ['Content-Type: text/calendar; charset=utf-8; method=REQUEST']
  })])
  await openMessage(app, subject)
  const card = app.getByRole('region', { name: 'Invitation' })
  await expect(card.getByRole('heading', { name: invite.summary })).toBeVisible()
  await expect(card).toContainText(invite.location)
  await expect(card.getByRole('link', { name: /^Join/ })).toHaveAttribute('href', invite.join)
  expect(await stored(dav, calendar)).toEqual([])
  await card.getByRole('button', { name: 'Add to Calendar' }).click()
  await expect(card.getByTestId('invitation-status')).toHaveText('In your calendar · Personal')
  const added = await stored(dav, calendar)
  expect(added).toHaveLength(1)
  expect(added[0]).toEqual(expect.arrayContaining(['UID:' + invite.uid, 'DTSTART:' + invite.start, 'DTEND:' + invite.end, 'URL:' + invite.join]))
  expect(added[0]).not.toContain('METHOD:REQUEST')

  const buttons = ['Accept', 'Maybe', 'Decline']
  const prefixes = ['Accepted', 'Tentative', 'Declined']
  for (const [index, answer] of invite.answers.entries()) {
    const button = card.getByRole('button', { name: buttons[index], exact: true })
    await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    const messages = await waitParsed(host, 'INBOX', index + 1)
    expect(messages).toHaveLength(index + 1)
    const reply = messages.find(message => message.subject === prefixes[index] + ': ' + invite.summary)
    expect(addrs(reply?.to)).toEqual([host.email])
    expect(reply?.from?.value[0].address).toBe(user)
    const part = reply?.attachments.find(item => item.contentType === 'text/calendar')
    const lines = unfold(part?.content.toString('utf8') ?? '')
    expect(lines).toEqual(expect.arrayContaining(['METHOD:REPLY', 'UID:' + invite.uid, 'SEQUENCE:' + invite.sequence, 'ORGANIZER:mailto:' + host.email]))
    const attendees = lines.filter(line => line.startsWith('ATTENDEE'))
    expect(attendees).toHaveLength(1)
    expect(attendees[0]).toContain('PARTSTAT=' + answer)
    expect(attendees[0].endsWith(':mailto:' + user)).toBe(true)
    expect(attendees[0]).not.toContain('RSVP')
    const copies = await stored(dav, calendar)
    if (answer === 'DECLINED') expect(copies).toEqual([])
    else {
      expect(copies).toHaveLength(1)
      expect(copies[0]).toContain('UID:' + invite.uid)
      expect(copies[0].find(line => line.startsWith('ATTENDEE') && line.endsWith(':mailto:' + user))).toContain('PARTSTAT=' + answer)
    }
  }
  expect((await waitParsed(mailbox, 'Sent', 3)).map(message => message.subject).sort()).toEqual(prefixes.map(prefix => prefix + ': ' + invite.summary).sort())
})

function message(self: string, sample: Example, subject = sample.subject, headers: string[] = []) {
  return rawMessage({
    self, subject, from: organizer, date: new Date(sent), messageId: sample.id, body: sample.html ?? sample.text,
    headers: [...headers, ...(sample.bulk ? ['List-Unsubscribe: <mailto:leave@example.test>'] : []),
      'Content-Type: text/' + (sample.html ? 'html' : 'plain') + '; charset=utf-8']
  })
}

test('calendar.date-de, calendar.date-en and calendar.booking-markup require calendar.confirm-add and preserve the shared identity', async ({ app, user, mailbox }) => {
  const dav = new Dav(user)
  const calendar = await dav.mkcalendar('personal', 'Personal')
  await appendRaw(mailbox, 'INBOX', samples.map(sample => message(user, sample)))
  const region = app.getByRole('region', { name: 'Found in this message' })
  let count = 0
  for (const sample of samples) {
    await app.reload()
    const exact = app.locator('.message-row .message-subject').and(app.getByText(sample.subject, { exact: true }))
    await expect(exact).toHaveCount(1)
    await exact.click()
    await expect(app.locator('.message-view .message-subject')).toHaveText(sample.subject)
    await expect(app.locator('.message-view .message-content')).toContainText(sample.text.split(' ').slice(-2).join(' '))
    expect(await stored(dav, calendar)).toHaveLength(count)
    if (!sample.expected.length) {
      await expect(region).toHaveCount(0)
      continue
    }
    const [row] = sample.expected
    await expect(region.getByRole('heading', { name: row.title })).toBeVisible()
    await region.getByRole('button', { name: 'Add ' + row.title + ' to Calendar' }).click()
    await expect(region.getByRole('status')).toHaveText('Saved in Personal.')
    const copies = await stored(dav, calendar)
    expect(copies).toHaveLength(++count)
    const lines = copies.find(item => item.includes('UID:' + row.uid))
    expect(lines).toEqual(expect.arrayContaining(['SUMMARY:' + row.title, 'DTSTART:' + row.start, 'DTEND:' + row.end]))
  }
  expect(count).toBe(3)
})

test('calendar.exclude-junk and calendar.exclude-auth-fail suppress the same structured booking', async ({ app, mailbox, user }) => {
  const dav = new Dav(user)
  const calendar = await dav.mkcalendar('personal', 'Personal')
  const booking = samples.find(sample => sample.key === 'booking')!
  const forged = unique('Forged')
  const spam = unique('Spam')
  await mailbox.createFolder('Junk')
  await appendRaw(mailbox, 'INBOX', [message(user, booking, forged, [
    'Received: from out.example.test by mx.mailhost.test with ESMTP; Sat, 2 Jan 2027 09:00:00 +0000',
    'Authentication-Results: mx.mailhost.test; spf=fail smtp.mailfrom=example.test; dmarc=fail header.from=example.test'
  ])])
  await appendRaw(mailbox, 'Junk', [message(user, booking, spam)])
  const region = app.getByRole('region', { name: 'Found in this message' })
  await openMessage(app, forged)
  await expect(app.getByTestId('auth-warning')).toBeVisible()
  await expect(app.locator('.message-view .message-content')).toContainText(booking.text)
  await expect(region).toHaveCount(0)
  await openMailbox(app, 'Junk')
  await openRow(app, spam)
  await expect(app.locator('.message-view .message-content')).toContainText(booking.text)
  await expect(region).toHaveCount(0)
  expect(await stored(dav, calendar)).toEqual([])
})

test('calendar.join-event exposes the shared invitation destination in the calendar editor', async ({ app, user }) => {
  const dav = new Dav(user)
  const calendar = await dav.mkcalendar('personal', 'Personal')
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }).replace(/-/g, '')
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', 'BEGIN:VEVENT',
    'UID:' + invite.uid, 'DTSTAMP:' + invite.stamp, 'SUMMARY:' + invite.summary,
    'DTSTART;VALUE=DATE:' + today, 'URL:' + invite.join, 'END:VEVENT', 'END:VCALENDAR', '']
  await dav.put(calendar + 'meeting.ics', lines.join('\r\n'), 'text/calendar')
  expect((await stored(dav, calendar))[0]).toContain('URL:' + invite.join)
  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  await app.locator('.chip', { hasText: invite.summary }).click()
  const dialog = app.getByRole('dialog', { name: 'Edit event' })
  await expect(dialog.getByRole('link', { name: /^Join/ })).toHaveAttribute('href', invite.join)
})
