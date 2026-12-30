import { test, expect, Mailbox, uniqueUser, accountBody, TOKEN } from './fixtures'
import { Dav } from './dav'
import { appendRaw, openMessage, rawMessage } from './helpers-reading'
import { unique } from './helpers-sending'
import { openMailbox, openRow } from './helpers-actions'
import type { Page } from '@playwright/test'

test.use({ timezoneId: 'Europe/Berlin' })

const RECEIVED = 'Received: from out.shop.test by mx.mailhost.test with ESMTP; Sat, 26 Dec 2026 10:00:00 +0000'
const FAILED = 'Authentication-Results: mx.mailhost.test; spf=fail smtp.mailfrom=shop.test; dmarc=fail header.from=shop.test'

const found = (app: Page) => app.getByRole('region', { name: 'Found in this message' })
const stored = async (dav: Dav, cal: string) => Object.values(await dav.list(cal)).map((s) => s.replace(/\r?\n[ \t]/g, ''))
const nextYear = new Date().getFullYear() + 1

function booking(self: string, subject: string, name: string, headers: string[] = []) {
  const data = {
    '@context': 'http://schema.org', '@type': 'FoodEstablishmentReservation', reservationNumber: 'R-42',
    startTime: `${nextYear}-03-05T19:00:00+01:00`, reservationFor: { '@type': 'FoodEstablishment', name }
  }
  return rawMessage({
    self, subject, from: 'Shop <orders@shop.test>',
    headers: [...headers, 'Content-Type: text/html; charset=utf-8'],
    body: `<p>Your table is booked.</p><script type="application/ld+json">${JSON.stringify(data)}</script>`
  })
}

test('a booking and a date in the text are added only when asked, once', async ({ app, user, mailbox }) => {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const name = unique('Trattoria')
  const subject = unique('Booked')
  const planning = unique('Planung')
  await appendRaw(mailbox, 'INBOX', [
    booking(user, subject, name),
    rawMessage({ self: user, subject: planning, headers: ['Content-Type: text/plain; charset=utf-8'], body: `January 12, ${nextYear} at 14:00 -05:00\nPasst dir der 12.01.${nextYear} um 14 Uhr?` })
  ])

  await openMessage(app, subject)
  await expect(found(app).getByRole('heading', { name: `Table at ${name}` })).toBeVisible()
  await expect(found(app)).toContainText('19:00')
  expect(await stored(dav, cal)).toHaveLength(0)
  await found(app).getByRole('button', { name: `Add Table at ${name} to Calendar` }).click()
  await expect(found(app).getByRole('status')).toHaveText('Saved in Personal.')
  let copies = await stored(dav, cal)
  expect(copies).toHaveLength(1)
  expect(copies[0]).toContain(`SUMMARY:Table at ${name}`)
  expect(copies[0]).toContain(`DTSTART:${nextYear}0305T180000Z`)

  await openMessage(app, planning)
  await expect(found(app).getByRole('button', { name: /to Calendar/ })).toHaveCount(1)
  await expect(found(app)).toContainText(`12.01.${nextYear} um 14 Uhr`)
  await found(app).getByRole('button', { name: `Add ${planning} to Calendar` }).click()
  await expect(found(app).getByRole('status')).toHaveText('Saved in Personal.')
  copies = await stored(dav, cal)
  expect(copies).toHaveLength(2)
  expect(copies.join('\n')).toContain(`DTSTART:${nextYear}0112T140000`)
})

test('nothing is offered in Junk or for a sender that failed authentication', async ({ app, user, mailbox }) => {
  const dav = new Dav(user)
  await dav.mkcalendar('personal', 'Personal')
  const good = unique('Good')
  const forged = unique('Forged')
  const spam = unique('Spam')
  await mailbox.createFolder('Junk')
  await appendRaw(mailbox, 'INBOX', [booking(user, good, 'Roma'), booking(user, forged, 'Roma', [RECEIVED, FAILED])])
  await appendRaw(mailbox, 'Junk', [booking(user, spam, 'Roma')])

  await openMessage(app, good)
  await expect(found(app)).toBeVisible()
  await openMessage(app, forged)
  await expect(app.getByTestId('auth-warning')).toBeVisible()
  await expect(app.locator('.message-view .message-content')).toContainText('Your table is booked.')
  await expect(found(app)).toHaveCount(0)

  await openMailbox(app, 'Junk')
  await openRow(app, spam)
  await expect(app.locator('.message-view .message-content')).toContainText('Your table is booked.')
  await expect(found(app)).toHaveCount(0)
})

test('in All Inboxes the event goes into the calendar of the account that has the mail', async ({ app, user, request, baseURL }) => {
  const second = new Mailbox(uniqueUser('second'))
  await second.with(async () => {})
  const own = new Dav(user)
  const ownCal = await own.mkcalendar('personal', 'Personal')
  const other = new Dav(second.email)
  const otherCal = await other.mkcalendar('theirs', 'Theirs')
  const subject = unique('Second booking')
  await appendRaw(second, 'INBOX', [booking(second.email, subject, 'Roma')])
  const added = await request.post(`${baseURL}/api/accounts`, { headers: { 'x-leoposta-token': TOKEN }, data: accountBody(second.email) })
  expect(added.status(), await added.text()).toBe(200)
  await app.reload()

  await app.locator('.sidebar .folder-item', { hasText: 'All Inboxes' }).click()
  await openRow(app, subject)
  await found(app).getByRole('button', { name: 'Add Table at Roma to Calendar' }).click()
  await expect(found(app).getByRole('status')).toHaveText('Saved in Theirs.')
  expect(await stored(other, otherCal)).toHaveLength(1)
  expect(await stored(own, ownCal)).toHaveLength(0)
})
