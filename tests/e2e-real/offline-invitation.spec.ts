import { execFileSync } from 'node:child_process'
import { test, expect, TOKEN } from './fixtures'
import { Dav } from './dav'
import { appendRaw, openMessage, rawMessage } from './helpers-reading'
import { envelopesFor, newRecipient, unique } from './helpers-sending'
import { copied } from './helpers-offline'
import { openRow } from './helpers-actions'

const imap = (action: 'stop-imap' | 'start-imap') => execFileSync('bash', ['tests/stack/stack.sh', action], { stdio: 'pipe' })
const reconnect = 'Reconnect to the mail server and reopen this invitation to respond.'

test.use({ allowApiErrors: [[/api\/idle/, /^POST \/api\/message\/[^/]+\/invitation\/reply\?.* -> 503 .*invitation_offline/, /status of 503/], { scope: 'test' }] })

test('a live invitation loses its actions when IMAP stops and its copy cannot send a reply or change the reachable calendar', async ({ app, user, mailbox, request, baseURL }) => {
  test.setTimeout(150000)
  const dav = new Dav(user)
  const calendar = await dav.mkcalendar('work', 'Work')
  const organizer = (await newRecipient()).email
  const title = unique('Remote planning')
  const uid = unique('offline-meeting').replace(' ', '-') + '@example.test'
  const headers = { 'x-leoposta-token': TOKEN, 'x-account': user }
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example//Planning//EN', 'METHOD:REQUEST',
    'BEGIN:VEVENT', 'UID:' + uid, 'DTSTAMP:20261010T070000Z', 'DTSTART:20271012T090000Z',
    'DTEND:20271012T093000Z', 'SUMMARY:' + title, 'ORGANIZER:mailto:' + organizer,
    'ATTENDEE;RSVP=TRUE;PARTSTAT=NEEDS-ACTION:mailto:' + user, 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n')
  const mail = rawMessage({
    self: user, subject: title, from: organizer,
    headers: ['Content-Type: multipart/alternative; boundary="planning"'],
    body: ['--planning', 'Content-Type: text/plain; charset=utf-8', '', 'Keep this agenda visible.',
      '--planning', 'Content-Type: text/calendar; charset=utf-8; method=REQUEST', '', ics, '--planning--', ''].join('\r\n'),
  })
  await appendRaw(mailbox, 'INBOX', [mail])
  const [message] = await mailbox.messages('INBOX')
  const path = baseURL + '/api/message/' + message.uid
  const sync = () => request.post(baseURL + '/api/offline/sync', { headers, data: { email: user } })
  await sync()
  await copied(request, baseURL!, user, 1)
  await openMessage(app, title)
  const card = app.getByRole('region', { name: 'Invitation' })
  const accept = card.getByRole('button', { name: 'Accept', exact: true })
  await expect(card.getByTestId('invitation-status')).toContainText('Not in your calendar')
  await expect(accept).toBeEnabled()
  const answers = () => envelopesFor('Accepted: ' + title)
  expect(await answers()).toHaveLength(0)
  expect(await dav.list(calendar)).toEqual({})
  imap('stop-imap')
  try {
    const attempt = app.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/invitation/reply'))
    await accept.click()
    const response = await attempt
    expect(response.status()).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'invitation_offline' })
    await expect(card.getByText(reconnect)).toBeVisible()
    await expect(card.getByRole('button')).toHaveCount(0)
    await app.reload()
    await openRow(app, title)
    await expect(app.locator('.message-content')).toContainText('Keep this agenda visible.')
    await expect(card.getByRole('heading', { name: title })).toBeVisible()
    await expect(card.getByText(reconnect)).toBeVisible()
    await expect(card.getByRole('button')).toHaveCount(0)
    const detail = await request.get(path + '?folder=INBOX', { headers })
    expect((await detail.json()).offline).toBe(true)
    for (const action of ['add', 'remove', 'reply']) {
      const result = await request.post(path + '/invitation/' + action, {
        headers, params: { folder: 'INBOX', calendar, confirm: '1' }, data: { partstat: 'ACCEPTED', resend: true },
      })
      expect(result.status()).toBe(503)
      expect(await result.json()).toMatchObject({ code: 'invitation_offline' })
    }
    expect(await answers()).toHaveLength(0)
    expect(await dav.list(calendar)).toEqual({})
  } finally {
    imap('start-imap')
  }
  await sync()
  await app.reload()
  await openRow(app, title)
  await expect(accept).toBeEnabled()
  expect(await answers()).toHaveLength(0)
  expect(await dav.list(calendar)).toEqual({})
  await accept.click()
  await expect(card.getByTestId('invitation-status')).toContainText('You accepted')
  await expect.poll(async () => (await answers()).length).toBe(1)
  const [answer] = await answers()
  expect(answer.to).toEqual([organizer])
  const stored = Object.values(await dav.list(calendar))
  expect(stored).toHaveLength(1)
  expect(stored[0]).toContain('UID:' + uid)
  expect(stored[0]).toContain('PARTSTAT=ACCEPTED')
})
