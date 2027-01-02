import { test, expect, TOKEN } from './fixtures'
import { Dav } from './dav'
import { appendRaw, openMessage, rawMessage } from './helpers-reading'
import { envelopesFor, newRecipient, waitParsed, unique } from './helpers-sending'
import { specialItem } from './helpers-folders'
import { openPreferences, openMailbox, openRow } from './helpers-actions'
import type { Page } from '@playwright/test'

test.use({ timezoneId: 'Europe/Berlin' })

const ORGANIZER = 'organizer@example.test'
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function invitationIcs(user: string, uid: string, { method = 'REQUEST', sequence = 0, summary = 'Planning' } = {}) {
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example Corp//Planner//EN', `METHOD:${method}`,
    'BEGIN:VEVENT', `UID:${uid}`, `SEQUENCE:${sequence}`, 'DTSTAMP:20261208T090000Z',
    'DTSTART:20261215T090000Z', 'DTEND:20261215T103000Z', `SUMMARY:${summary}`, 'LOCATION:Room 4',
    `ORGANIZER;CN=Olga Organizer:mailto:${ORGANIZER}`,
    `ATTENDEE;CN=Olga Organizer;PARTSTAT=ACCEPTED:mailto:${ORGANIZER}`,
    `ATTENDEE;CN=Erika Muster;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${user}`,
    ...(method === 'CANCEL' ? ['STATUS:CANCELLED'] : []),
    'END:VEVENT', 'END:VCALENDAR'
  ].join('\r\n')
}

function invitationMail(user: string, subject: string, calendar: string, method = 'REQUEST', from = `Olga Organizer <${ORGANIZER}>`) {
  return rawMessage({
    self: user, subject, from,
    headers: ['Content-Type: multipart/alternative; boundary="inv"'],
    body: ['--inv', 'Content-Type: text/plain; charset=utf-8', '', 'You are invited.', '--inv', `Content-Type: text/calendar; charset=utf-8; method=${method}`, '', calendar, '--inv--', ''].join('\r\n')
  })
}

const card = (app: Page) => app.getByRole('region', { name: 'Invitation' })
const stored = async (dav: Dav, cal: string) => Object.values(await dav.list(cal)).map((s) => s.replace(/\r?\n[ \t]/g, ''))

test('an invitation from a mail: Add to Calendar, Accept tells the organizer and keeps the answer, Decline removes it, a cancellation removes it too', async ({ app, user, mailbox, request, baseURL }) => {
  const dav = new Dav(user)
  const personal = await dav.mkcalendar('personal', 'Personal')
  const work = await dav.mkcalendar('work', 'Work')
  const calendars = await (await request.get(`${baseURL}/api/calendar/calendars`, { headers: { 'x-leoposta-token': TOKEN, 'x-account': user } })).json()
  const workUri = calendars.calendars.find((c: { displayname: string }) => c.displayname === 'Work').href
  const set = await request.put(`${baseURL}/api/defaults`, { headers: { 'x-leoposta-token': TOKEN, 'x-account': user }, data: { calendar: workUri } })
  expect(set.status()).toBe(200)
  const uid = `plan-${Date.now()}@example.test`
  const title = unique('Planning')
  await appendRaw(mailbox, 'INBOX', [invitationMail(user, `Invitation: ${title}`, invitationIcs(user, uid, { summary: title }))])

  await openMessage(app, `Invitation: ${title}`)
  await expect(card(app).getByRole('heading', { name: title })).toBeVisible()
  await expect(card(app)).toContainText('10:00 – 11:30')
  await expect(card(app)).toContainText('Room 4')
  await expect(card(app)).toContainText(`Organizer: Olga Organizer <${ORGANIZER}>`)
  await expect(card(app).getByTestId('invitation-sender-warning')).toHaveCount(0)
  await expect(app.locator('.attachments')).toHaveCount(0)
  await expect(app.locator('.message-row').filter({ hasText: `Invitation: ${title}` }).getByRole('img', { name: 'Has attachments' })).toHaveCount(0)
  await expect(card(app).getByTestId('invitation-status')).toHaveText('Not in your calendar · Work')

  await card(app).getByRole('button', { name: 'Add to Calendar' }).click()
  await expect(card(app).getByTestId('invitation-status')).toHaveText('In your calendar · Work')
  let copies = await stored(dav, work)
  expect(copies).toHaveLength(1)
  expect(copies[0]).toContain(`UID:${uid}`)
  expect(copies[0]).not.toMatch(/^METHOD:/m)
  await expect(card(app).getByRole('button', { name: 'Add to Calendar' })).toHaveCount(0)

  await card(app).getByRole('button', { name: 'Accept' }).click()
  await expect(card(app).getByRole('status').filter({ hasText: 'Accepted — the organizer was told.' })).toBeVisible()
  await expect(card(app).getByRole('button', { name: 'Accept' })).toHaveAttribute('aria-pressed', 'true')
  await expect(card(app).getByTestId('invitation-status')).toHaveText('You accepted · Work')
  await expect.poll(async () => (await envelopesFor(`Accepted: ${title}`)).length).toBe(1)
  const [accepted] = await envelopesFor(`Accepted: ${title}`)
  expect(accepted.to).toEqual([ORGANIZER])
  const part = accepted.parsed.attachments.find((a) => a.contentType === 'text/calendar')
  const reply = (part ? part.content.toString('utf8') : '').replace(/\r?\n[ \t]/g, '')
  expect(reply).toContain('METHOD:REPLY')
  expect(reply).toMatch(new RegExp(`^ATTENDEE[^\\r\\n]*PARTSTAT=ACCEPTED[^\\r\\n]*:mailto:${esc(user)}\\r?$`, 'im'))
  expect(reply.match(/^ATTENDEE/gm)).toHaveLength(1)
  copies = await stored(dav, work)
  expect(copies).toHaveLength(1)
  expect(copies[0]).toMatch(/PARTSTAT=ACCEPTED[^\r\n]*:mailto:/i)
  expect(copies[0]).not.toMatch(new RegExp(`RSVP=TRUE[^\\r\\n]*${esc(user)}`, 'i'))
  const sent = await waitParsed(mailbox, 'Sent')
  expect(sent.map((m) => m.subject)).toContain(`Accepted: ${title}`)

  await card(app).getByRole('button', { name: 'Decline' }).click()
  await expect(card(app).getByRole('status').filter({ hasText: 'Declined — the organizer was told.' })).toBeVisible()
  await expect.poll(async () => (await envelopesFor(`Declined: ${title}`)).length).toBe(1)
  await expect.poll(async () => (await stored(dav, work)).length).toBe(0)
  await expect(card(app).getByRole('button', { name: 'Decline' })).toHaveAttribute('aria-pressed', 'true')
  await expect(card(app).getByRole('button', { name: 'Add to Calendar' })).toBeVisible()
  await expect(card(app).getByTestId('invitation-status')).toHaveText('You declined')

  await card(app).getByRole('button', { name: 'Add to Calendar' }).click()
  await expect.poll(async () => (await stored(dav, work)).length).toBe(1)
  await appendRaw(mailbox, 'INBOX', [invitationMail(user, `Cancelled: ${title}`, invitationIcs(user, uid, { method: 'CANCEL', sequence: 1, summary: title }), 'CANCEL')])
  await openMessage(app, `Cancelled: ${title}`)
  await expect(card(app).getByTestId('invitation-status')).toHaveText('This event was cancelled')
  await expect(card(app).getByRole('button', { name: /Accept|Maybe|Decline/ })).toHaveCount(0)
  await card(app).getByRole('button', { name: 'Remove from Calendar' }).click()
  await expect(card(app).getByRole('status').filter({ hasText: 'Removed from your calendar.' })).toBeVisible()
  expect(await stored(dav, work)).toHaveLength(0)
  expect(await stored(dav, personal)).toHaveLength(0)
})

test('a newer version of an invitation offers Update in Calendar and keeps the earlier answer', async ({ app, user, mailbox }) => {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const uid = `update-${Date.now()}@example.test`
  const title = unique('Review')
  await appendRaw(mailbox, 'INBOX', [invitationMail(user, `Invitation: ${title}`, invitationIcs(user, uid, { summary: title }))])
  await openMessage(app, `Invitation: ${title}`)
  await card(app).getByRole('button', { name: 'Maybe' }).click()
  await expect(card(app).getByTestId('invitation-status')).toHaveText('You tentatively accepted · Personal')
  await expect.poll(async () => (await stored(dav, cal)).length).toBe(1)

  await appendRaw(mailbox, 'INBOX', [invitationMail(user, `Updated invitation: ${title}`, invitationIcs(user, uid, { sequence: 2, summary: `${title} (moved)` }))])
  await openMessage(app, `Updated invitation: ${title}`)
  await expect(card(app).getByTestId('invitation-status')).toHaveText('Newer than your calendar copy · Personal')
  await card(app).getByRole('button', { name: 'Update in Calendar' }).click()
  await expect(card(app).getByTestId('invitation-status')).toHaveText('You tentatively accepted · Personal')
  const [copy] = await stored(dav, cal)
  expect(copy).toContain(`SUMMARY:${title} (moved)`)
  expect(copy).toContain('SEQUENCE:2')
  expect(copy).toMatch(/PARTSTAT=TENTATIVE[^\r\n]*:mailto:/i)
  expect(await envelopesFor(`Tentative: ${title}`)).toHaveLength(1)
})

test('adding an invitation with a reserved UID keeps the existing calendar file intact', async ({ app, user, mailbox }) => {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const uid = 'uid-' + 'a'.repeat(32)
  const existing = invitationIcs(user, 'existing@example.test', { summary: 'Existing plan' }).replace(/METHOD:REQUEST\r\n/, '')
  await dav.put(cal + uid + '.ics', existing, 'text/calendar')
  const title = unique('Planning')
  await appendRaw(mailbox, 'INBOX', [invitationMail(user, title, invitationIcs(user, uid, { summary: title }))])
  await openMessage(app, title)
  await card(app).getByRole('button', { name: 'Add to Calendar' }).click()
  await expect(card(app).getByTestId('invitation-status')).toHaveText('In your calendar · Personal')
  const events = await stored(dav, cal)
  expect(events).toHaveLength(2)
  expect(events).toEqual(expect.arrayContaining([expect.stringContaining('SUMMARY:Existing plan'), expect.stringContaining('SUMMARY:' + title)]))
})

test('an occupied invitation target returns a conflict and leaves the other event intact', async ({ app, user, mailbox, request, baseURL }) => {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const uid = 'planning-now'
  const title = unique('External plan')
  await appendRaw(mailbox, 'INBOX', [invitationMail(user, title, invitationIcs(user, uid, { summary: title }))])
  await openMessage(app, title)
  await expect(card(app).getByTestId('invitation-status')).toHaveText('Not in your calendar · Personal')
  const other = invitationIcs(user, 'other@example.test', { summary: 'Existing plan' }).replace(/METHOD:REQUEST\r\n/, '')
  await dav.put(cal + uid + '.ics', other, 'text/calendar')
  const id = (await mailbox.messages('INBOX')).find(m => m.subject === title)!.uid
  const result = await request.post(baseURL + '/api/message/' + id + '/invitation/add?folder=INBOX&calendar=' + encodeURIComponent(cal),
    { headers: { 'x-leoposta-token': TOKEN, 'x-account': user } })
  expect(result.status()).toBe(409)
  expect(await result.json()).toMatchObject({ code: 'calendar_conflict' })
  expect(await stored(dav, cal)).toEqual([expect.stringContaining('SUMMARY:Existing plan')])
})

test('an invitation whose UID cannot be a file name is added once, updated and removed', async ({ app, user, mailbox }) => {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const uid = `a$b:c'd*e-${Date.now()}@example.test`
  const title = unique('Odd name')
  await appendRaw(mailbox, 'INBOX', [
    invitationMail(user, `Invitation: ${title}`, invitationIcs(user, uid, { summary: title })),
    invitationMail(user, `Updated: ${title}`, invitationIcs(user, uid, { sequence: 2, summary: `${title} (moved)` })),
    invitationMail(user, `Cancelled: ${title}`, invitationIcs(user, uid, { method: 'CANCEL', sequence: 3, summary: title }), 'CANCEL')
  ])

  await openMessage(app, `Invitation: ${title}`)
  await card(app).getByRole('button', { name: 'Add to Calendar' }).click()
  await expect(card(app).getByTestId('invitation-status')).toHaveText('In your calendar · Personal')
  let copies = await stored(dav, cal)
  expect(copies).toHaveLength(1)
  expect(copies[0]).toContain(`UID:${uid}`)

  await openMessage(app, `Updated: ${title}`)
  await card(app).getByRole('button', { name: 'Update in Calendar' }).click()
  await expect(card(app).getByTestId('invitation-status')).toHaveText('In your calendar · Personal')
  copies = await stored(dav, cal)
  expect(copies).toHaveLength(1)
  expect(copies[0]).toContain(`SUMMARY:${title} (moved)`)

  await openMessage(app, `Cancelled: ${title}`)
  await card(app).getByRole('button', { name: 'Remove from Calendar' }).click()
  await expect(card(app).getByRole('status').filter({ hasText: 'Removed from your calendar.' })).toBeVisible()
  expect(await stored(dav, cal)).toHaveLength(0)
})

for (const [kind, written, inCalendar] of [
  ['an escaped comma', 'a\\,b', 'a\\,b'],
  ['a comma that was not escaped', 'a,b', 'a\\,b'],
  ['a semicolon', 'a;b', 'a\\;b'],
  ['a backslash', 'a\\b', 'a\\\\b']
]) {
  test(`an invitation whose UID has ${kind} is found again after Add, to answer, update and remove it`, async ({ app, user, mailbox }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const stamp = `-${Date.now()}@example.test`
    const uid = written + stamp
    const title = unique('Escaped')
    await appendRaw(mailbox, 'INBOX', [
      invitationMail(user, `Invitation: ${title}`, invitationIcs(user, uid, { summary: title })),
      invitationMail(user, `Updated: ${title}`, invitationIcs(user, uid, { sequence: 2, summary: `${title} (moved)` })),
      invitationMail(user, `Cancelled: ${title}`, invitationIcs(user, uid, { method: 'CANCEL', sequence: 3, summary: title }), 'CANCEL')
    ])

    await openMessage(app, `Invitation: ${title}`)
    await card(app).getByRole('button', { name: 'Add to Calendar' }).click()
    await expect(card(app).getByTestId('invitation-status')).toHaveText('In your calendar · Personal')
    let copies = await stored(dav, cal)
    expect(copies).toHaveLength(1)
    expect(copies[0]).toContain(`UID:${inCalendar}${stamp}\r\n`)
    await openMessage(app, `Invitation: ${title}`)
    await expect(card(app).getByTestId('invitation-status')).toHaveText('In your calendar · Personal')

    await card(app).getByRole('button', { name: 'Accept' }).click()
    await expect(card(app).getByTestId('invitation-status')).toHaveText('You accepted · Personal')
    await expect.poll(async () => (await envelopesFor(`Accepted: ${title}`)).length).toBe(1)
    expect(await stored(dav, cal)).toHaveLength(1)

    await openMessage(app, `Updated: ${title}`)
    await expect(card(app).getByTestId('invitation-status')).toHaveText('Newer than your calendar copy · Personal')
    await card(app).getByRole('button', { name: 'Update in Calendar' }).click()
    await expect(card(app).getByTestId('invitation-status')).toHaveText('You accepted · Personal')
    copies = await stored(dav, cal)
    expect(copies).toHaveLength(1)
    expect(copies[0]).toContain(`SUMMARY:${title} (moved)`)

    await openMessage(app, `Cancelled: ${title}`)
    await card(app).getByRole('button', { name: 'Remove from Calendar' }).click()
    await expect(card(app).getByRole('status').filter({ hasText: 'Removed from your calendar.' })).toBeVisible()
    expect(await stored(dav, cal)).toHaveLength(0)
  })
}

test('default calendar and address book are chosen in Preferences and used by new events and contacts', async ({ app, user }) => {
  const dav = new Dav(user)
  await dav.mkcalendar('personal', 'Personal')
  await dav.mkcalendar('work', 'Work')
  await dav.mkaddressbook('friends', 'Friends')
  await dav.mkaddressbook('colleagues', 'Colleagues')
  await openPreferences(app)
  await app.getByRole('button', { name: `Edit ${user}` }).click()
  await app.getByLabel('Default calendar').selectOption({ label: 'Work' })
  await expect(app.getByText('Default calendar saved.')).toBeVisible()
  await app.getByLabel('Default address book').selectOption({ label: 'Colleagues' })
  await expect(app.getByText('Default address book saved.')).toBeVisible()

  await app.reload()
  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  await expect(app.locator('.calendar')).toBeVisible()
  await app.locator('.cell').nth(10).click()
  await expect(app.getByRole('heading', { name: 'New event' })).toBeVisible()
  await expect(app.getByLabel('Target calendar')).toHaveValue(/\/work\/?$/)
  await app.getByRole('dialog', { name: 'New event' }).getByRole('button', { name: 'Cancel' }).click()

  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await app.getByRole('button', { name: '+ New contact' }).click()
  await expect(app.getByLabel('Create in')).toHaveValue(/\/colleagues\/?$/)
  await app.getByRole('dialog', { name: 'New contact' }).getByRole('button', { name: 'Cancel' }).click()

  await openPreferences(app)
  await app.getByRole('button', { name: `Edit ${user}` }).click()
  await expect(app.getByLabel('Default calendar')).toHaveValue(/\/work\/?$/)
  await expect(app.getByLabel('Default address book')).toHaveValue(/\/colleagues\/?$/)
})

test.describe('one date of a series that is already in the calendar', () => {
  const vcalendar = (method: string | null, events: string[][]) => [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example Corp//Planner//EN', ...(method ? [`METHOD:${method}`] : []),
    ...events.flatMap((e) => ['BEGIN:VEVENT', 'DTSTAMP:20261208T090000Z', `ORGANIZER;CN=Olga Organizer:mailto:${ORGANIZER}`, ...e, 'END:VEVENT']),
    'END:VCALENDAR', ''
  ].join('\r\n')

  const series = (user: string, uid: string, summary: string) => vcalendar(null, [[
    `UID:${uid}`, 'DTSTART:20261215T090000Z', 'DTEND:20261215T100000Z', 'RRULE:FREQ=WEEKLY;COUNT=3', `SUMMARY:${summary}`,
    `ATTENDEE;CN=Erika Muster;PARTSTAT=ACCEPTED:mailto:${user}`
  ]])

  const oneDate = (user: string, uid: string, summary: string, method: 'REQUEST' | 'CANCEL', day: string, sequence: number) => vcalendar(method, [[
    `UID:${uid}`, `SEQUENCE:${sequence}`, `RECURRENCE-ID:202612${day}T090000Z`, `DTSTART:202612${day}T130000Z`, `DTEND:202612${day}T140000Z`, `SUMMARY:${summary}`,
    `ATTENDEE;CN=Erika Muster;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${user}`
  ]])

  test('Update in Calendar and Remove from Calendar change that date and keep the series', async ({ app, user, mailbox }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const uid = `series-${Date.now()}@example.test`
    const title = unique('Weekly')
    await dav.put(`${cal}series.ics`, series(user, uid, title), 'text/calendar')
    await appendRaw(mailbox, 'INBOX', [
      invitationMail(user, `Moved: ${title}`, oneDate(user, uid, `${title} (moved)`, 'REQUEST', '22', 1)),
      invitationMail(user, `Cancelled: ${title}`, oneDate(user, uid, title, 'CANCEL', '29', 2), 'CANCEL')
    ])

    await openMessage(app, `Moved: ${title}`)
    await card(app).getByRole('button', { name: 'Update in Calendar' }).click()
    await expect(card(app).getByRole('status').filter({ hasText: 'Saved in Personal.' })).toBeVisible()
    await expect(card(app).getByTestId('invitation-status')).not.toContainText('Newer than your calendar copy')
    await expect(card(app).getByRole('button', { name: 'Update in Calendar' })).toHaveCount(0)
    let copies = await stored(dav, cal)
    expect(copies).toHaveLength(1)
    expect(copies[0]).toContain('RRULE:FREQ=WEEKLY;COUNT=3')
    expect(copies[0]).toContain('RECURRENCE-ID:20261222T090000Z')
    expect(copies[0]).toContain(`SUMMARY:${title} (moved)`)
    expect(copies[0].match(/^BEGIN:VEVENT/gm)).toHaveLength(2)

    await openMessage(app, `Cancelled: ${title}`)
    await card(app).getByRole('button', { name: 'Remove from Calendar' }).click()
    await expect(card(app).getByRole('status').filter({ hasText: 'Removed from your calendar.' })).toBeVisible()
    copies = await stored(dav, cal)
    expect(copies).toHaveLength(1)
    expect(copies[0]).toContain('EXDATE:20261229T090000Z')
    expect(copies[0]).toContain('RRULE:FREQ=WEEKLY;COUNT=3')
    expect(copies[0].match(/^BEGIN:VEVENT/gm)).toHaveLength(2)
  })

  test('Decline of one date takes out that date and keeps the series', async ({ app, user, mailbox }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const uid = `decline-${Date.now()}@example.test`
    const title = unique('Standup')
    await dav.put(`${cal}series.ics`, series(user, uid, title), 'text/calendar')
    await appendRaw(mailbox, 'INBOX', [invitationMail(user, `One date: ${title}`, oneDate(user, uid, title, 'REQUEST', '22', 0))])

    await openMessage(app, `One date: ${title}`)
    await card(app).getByRole('button', { name: 'Decline' }).click()
    await expect(card(app).getByRole('status').filter({ hasText: 'Declined — the organizer was told.' })).toBeVisible()
    await expect.poll(async () => (await envelopesFor(`Declined: ${title}`)).length).toBe(1)
    const copies = await stored(dav, cal)
    expect(copies).toHaveLength(1)
    expect(copies[0]).toContain('EXDATE:20261222T090000Z')
    expect(copies[0]).toContain('RRULE:FREQ=WEEKLY;COUNT=3')
  })
})

test('an invitation whose organizer is not the sender says where the answer goes', async ({ app, user, mailbox }) => {
  const title = unique('Borrowed')
  const calendar = invitationIcs(user, `borrowed-${Date.now()}@example.test`, { summary: title })
  await appendRaw(mailbox, 'INBOX', [invitationMail(user, title, calendar, 'REQUEST', 'Eve <eve@example.test>')])
  await openMessage(app, title)
  await expect(card(app).getByTestId('invitation-sender-warning')).toHaveText(`This mail came from eve@example.test, but an answer goes to ${ORGANIZER}.`)
})

test('a mail that names a known event of another organizer changes the calendar only after a question', async ({ app, user, mailbox, request, baseURL }) => {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const uid = `known-${Date.now()}@example.test`
  const title = unique('Board')
  const hostile = (method: string, sequence: number) => invitationIcs(user, uid, { method, sequence, summary: `${title} (fake)` }).replaceAll(ORGANIZER, 'eve@example.test')
  await dav.put(`${cal}board.ics`, invitationIcs(user, uid, { summary: title }).replace(/METHOD:REQUEST\r\n/, ''), 'text/calendar')
  await appendRaw(mailbox, 'INBOX', [
    invitationMail(user, `Update: ${title}`, hostile('REQUEST', 5), 'REQUEST', 'Eve <eve@example.test>'),
    invitationMail(user, `Cancelled: ${title}`, hostile('CANCEL', 6), 'CANCEL', 'Eve <eve@example.test>')
  ])

  await openMessage(app, `Update: ${title}`)
  await card(app).getByRole('button', { name: 'Accept' }).click()
  const replace = app.getByRole('dialog', { name: 'Replace this event in your calendar?' })
  await expect(replace).toContainText(title)
  const box = (await replace.boundingBox())!
  expect(Math.abs(box.x + box.width / 2 - app.viewportSize()!.width / 2)).toBeLessThan(2)
  await expect(replace).toContainText(`organized by ${ORGANIZER}. This mail names eve@example.test.`)
  await replace.getByRole('button', { name: 'Cancel' }).click()
  await expect(replace).toHaveCount(0)
  await card(app).getByRole('button', { name: 'Accept' }).click()
  await expect(replace).toBeVisible()
  await specialItem(app, 'Inbox').evaluate(el => (el as HTMLElement).click())
  await expect(replace).toHaveCount(0)
  await expect(replace).toHaveCount(0)
  expect((await stored(dav, cal))[0]).toContain(`SUMMARY:${title}\r\n`)
  expect(await envelopesFor(`Accepted: ${title} (fake)`)).toHaveLength(0)

  const uidOf = (await mailbox.messages('INBOX')).find((m) => m.subject === `Cancelled: ${title}`)!.uid
  const direct = await request.post(`${baseURL}/api/message/${uidOf}/invitation/remove?folder=INBOX&calendar=${encodeURIComponent(cal)}`, { headers: { 'x-leoposta-token': TOKEN, 'x-account': user } })
  expect(direct.status(), await direct.text()).toBe(409)

  await openMessage(app, `Cancelled: ${title}`)
  await card(app).getByRole('button', { name: 'Remove from Calendar' }).click()
  const remove = app.getByRole('dialog', { name: 'Remove this event from your calendar?' })
  await expect(remove).toBeVisible()
  expect(await stored(dav, cal)).toHaveLength(1)
  await remove.getByRole('button', { name: 'Remove Event' }).click()
  await expect(card(app).getByRole('status').filter({ hasText: 'Removed from your calendar.' })).toBeVisible()
  expect(await stored(dav, cal)).toHaveLength(0)
})

test.describe('the mail server does not confirm the answer', () => {
  test.use({ allowApiErrors: [[/invitation\/reply.* -> 409 .*send_unknown/, /status of 409/], { scope: 'test' }] })

  test('it is not sent again without a question, and then with the same Message-ID', async ({ app, user, mailbox }) => {
    const organizer = await newRecipient('dropped-once-')
    const title = unique('Unconfirmed')
    const ics = invitationIcs(user, `unconfirmed-${Date.now()}@example.test`, { summary: title }).replaceAll(ORGANIZER, organizer.email)
    await appendRaw(mailbox, 'INBOX', [invitationMail(user, `Invitation: ${title}`, ics)])
    await openMessage(app, `Invitation: ${title}`)
    await card(app).getByRole('button', { name: 'Accept' }).click()
    const question = app.getByRole('dialog', { name: 'Send this answer again?' })
    await expect(question).toContainText('may already have been sent')
    expect(await envelopesFor(`Accepted: ${title}`)).toHaveLength(1)
    await question.getByRole('button', { name: 'Send again' }).click()
    await expect(card(app).getByTestId('invitation-status')).toHaveText('You accepted')
    const sent = await envelopesFor(`Accepted: ${title}`)
    expect(sent).toHaveLength(2)
    expect(sent[0].parsed.messageId).toBe(sent[1].parsed.messageId)
    expect((await waitParsed(mailbox, 'Sent')).map((m) => m.subject)).toEqual([`Accepted: ${title}`])
  })
})

test('a calendar reminder needs confirmation before an older invitation removes it', async ({ app, user, mailbox }) => {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const title = unique('Planning')
  const invite = invitationIcs(user, unique('meeting'), { summary: title })
  const copy = invite.replace('METHOD:REQUEST\r\n', '').replace('SEQUENCE:0', 'SEQUENCE:2').replace('END:VEVENT', 'BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:Call\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VEVENT')
  await dav.put(`${cal}meeting.ics`, copy, 'text/calendar')
  await appendRaw(mailbox, 'INBOX', [invitationMail(user, title, invite)])
  await openMessage(app, title)
  await card(app).getByRole('button', { name: 'Accept' }).click()
  const replace = app.getByRole('dialog', { name: 'Replace this event in your calendar?' })
  await expect(replace).toContainText('This mail is older than the event in your calendar.')
  await replace.getByRole('button', { name: 'Cancel' }).click()
  expect((await stored(dav, cal))[0]).toContain('TRIGGER:-PT15M')
})

test.describe('A calendar update during the invitation preview', () => {
  test.use({ allowApiErrors: [[/^POST \/api\/message\/[^/]+\/invitation\/reply\?.* -> 409 .*calendar_conflict/, /status of 409/], { scope: 'test' }] })

  test('confirming a stale invitation cannot replace a newer calendar entry or send a reply', async ({ app, user, mailbox }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('work', 'Work')
    const href = cal + 'review.ics'
    const uid = 'review-' + Date.now() + '@example.test'
    const title = unique('Calendar review')
    const other = await newRecipient()
    const previous = invitationIcs(user, uid, { summary: title }).replace('METHOD:REQUEST\r\n', '')
    const offer = invitationIcs(user, uid, { sequence: 3, summary: title + ' request' }).replaceAll(ORGANIZER, other.email)
    await dav.put(href, previous, 'text/calendar')
    await appendRaw(mailbox, 'INBOX', [invitationMail(user, title, offer, 'REQUEST', other.email)])
    await openMessage(app, title)
    await card(app).getByRole('button', { name: 'Accept' }).click()
    const prompt = app.getByRole('dialog', { name: 'Replace this event in your calendar?' })
    await expect(prompt).toContainText(title)
    const changed = previous.replace('LOCATION:Room 4', 'LOCATION:Updated on the server')
    expect(changed).not.toEqual(previous)
    await dav.put(href, changed, 'text/calendar')
    const before = await dav.list(cal)
    expect(before[href]).toContain('LOCATION:Updated on the server')
    const result = app.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/invitation/reply'))
    await prompt.getByRole('button', { name: 'Answer and Replace' }).click()
    const response = await result
    expect(new URL(response.url()).searchParams.get('confirm')).toBe('1')
    expect(response.status()).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'calendar_conflict' })
    await expect(card(app).getByRole('alert')).toContainText('Open the invitation again.')
    expect(await dav.list(cal)).toEqual(before)
    expect(await envelopesFor('Accepted: ' + title + ' request')).toHaveLength(0)
    expect(await other.messages('INBOX')).toHaveLength(0)
  })
})

test.describe('An unanswered delivery after a calendar change', () => {
  test.use({ allowApiErrors: [[/invitation\/reply.* -> 409 .*(send_unknown|calendar_conflict)/, /status of 409/], { scope: 'test' }] })

  for (const withId of [true, false]) {
    const titleOfTest = withId ? 'an unknown invitation reply keeps its request ID through a calendar conflict, reopening and archiving until the user explicitly resends'
      : 'archiving an invitation without a Message-ID keeps an unknown answer protected until the user explicitly resends'

    test(titleOfTest, async ({ app, user, mailbox }) => {
      const organizer = await newRecipient('dropped-once-')
      const dav = new Dav(user)
      const calendar = await dav.mkcalendar('work', 'Work')
      const title = unique('Recovery')
      const ics = invitationIcs(user, unique('recovery').replace(' ', '-'), { summary: title }).replaceAll(ORGANIZER, organizer.email)
      const subject = 'Invitation: ' + title
      const originalId = withId ? '<' + unique('invitation-archive').replace(' ', '-') + '@example.test>' : undefined
      const raw = invitationMail(user, subject, ics, 'REQUEST', organizer.email).toString('utf8')
      const mail = raw.replace(/^Message-ID:[^\r\n]*\r\n/im, originalId ? 'Message-ID: ' + originalId + '\r\n' : '')
      await appendRaw(mailbox, 'INBOX', [Buffer.from(mail)])
      const source = (await mailbox.messages('INBOX')).find((m) => m.subject === subject)!
      const idOf = (raw?: string) => /^Message-ID:\s*([^\r\n]+)/im.exec(raw ?? '')?.[1].trim()
      expect(source.source).toBeTruthy()
      expect(idOf(source.source)).toBe(originalId)
      await mailbox.seed('Archive', Array.from({ length: source.uid === 2 ? 2 : 1 }, (_, i) => ({ subject: 'Existing archive item ' + i })))
      await openMessage(app, subject)
      const accept = card(app).getByRole('button', { name: 'Accept', exact: true })
      const prompt = app.getByRole('dialog', { name: 'Send this answer again?' })
      const answers = () => envelopesFor('Accepted: ' + title)
      const reply = async (click: () => Promise<void>, code: number) => {
        const result = app.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/invitation/reply'))
        await click()
        const response = await result
        expect(response.status()).toBe(code)
        return response.request().postDataJSON()
      }
      const original = await reply(() => accept.click(), 409)
      await expect(prompt).toContainText('may already have been sent')
      expect(await answers()).toHaveLength(1)
      const href = calendar + 'previous.ics'
      await dav.put(href, ics.replace('METHOD:REQUEST\r\n', '').replace('LOCATION:Room 4', 'LOCATION:Elsewhere'), 'text/calendar')
      const changed = await dav.list(calendar)
      const raced = await reply(() => prompt.getByRole('button', { name: 'Send again' }).click(), 409)
      expect(raced).toMatchObject({ sendId: original.sendId, resend: true })
      await expect(card(app).getByRole('alert')).toContainText('Open the invitation again.')
      expect(await dav.list(calendar)).toEqual(changed)
      await openMessage(app, subject)
      await expect(card(app)).toContainText('The delivery of your acceptance is not confirmed.')
      await expect(card(app).getByRole('button', { name: 'Decline' })).toHaveCount(0)
      await expect(card(app).getByRole('button', { name: 'Maybe' })).toHaveCount(0)
      expect(await answers()).toHaveLength(1)
      const check = await reply(() => accept.click(), 409)
      expect(check.sendId).toBe(original.sendId)
      expect(check.resend).toBeUndefined()
      await expect(prompt).toContainText('may already have been sent')
      expect(await answers()).toHaveLength(1)
      expect(await dav.list(calendar)).toEqual(changed)
      await prompt.getByRole('button', { name: 'Cancel' }).click()
      await expect(prompt).toHaveCount(0)
      await app.locator('.message-view').getByRole('button', { name: 'Archive', exact: true }).click()
      await mailbox.waitFor('Archive', (messages) => messages.some((m) => m.subject === subject))
      expect((await mailbox.messages('INBOX')).filter((m) => m.subject === subject)).toHaveLength(0)
      const archived = (await mailbox.messages('Archive')).filter((m) => m.subject === subject)
      expect(archived).toHaveLength(1)
      expect(archived[0].uid).not.toBe(source.uid)
      expect(idOf(archived[0].source)).toBe(originalId)
      expect(archived[0].source === source.source).toBe(true)
      await app.reload()
      await openMailbox(app, 'Archive')
      await openRow(app, subject)
      await expect(card(app)).toContainText('The delivery of your acceptance is not confirmed.')
      await expect(card(app).getByRole('button', { name: 'Decline' })).toHaveCount(0)
      await expect(card(app).getByRole('button', { name: 'Maybe' })).toHaveCount(0)
      expect(await answers()).toHaveLength(1)
      const reviewed = await reply(() => accept.click(), 409)
      expect(reviewed.sendId).toBe(original.sendId)
      expect(reviewed.resend).toBeUndefined()
      await expect(prompt).toContainText('may already have been sent')
      expect(await answers()).toHaveLength(1)
      expect(await dav.list(calendar)).toEqual(changed)
      const confirmed = await reply(() => prompt.getByRole('button', { name: 'Send again' }).click(), 200)
      expect(confirmed).toMatchObject({ sendId: original.sendId, resend: true })
      const sent = await answers()
      expect(sent).toHaveLength(2)
      expect(sent[1].parsed.messageId).toBe(sent[0].parsed.messageId)
      expect(Object.values(await dav.list(calendar))[0]).toContain('PARTSTAT=ACCEPTED')
    })
  }
})
