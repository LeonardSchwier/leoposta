import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { Dav, ics, ymd } from './dav'
import { appendRaw, openMessage, rawMessage } from './helpers-reading'
import { unique } from './helpers-sending'

const ZOOM = 'https://acme.zoom.us/j/123456789?pwd=abc'
const TEAMS = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0!'

async function follow(app: Page, name: string, url: string, protectedLink = false) {
  await app.context().route(`${new URL(url).origin}/**`, (route) => route.fulfill({ contentType: 'text/html', body: '<title>meeting</title>' }))
  const popup = app.waitForEvent('popup')
  const link = app.getByRole('link', { name })
  const [text, fill] = await link.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor])
  expect(text).not.toBe(fill)
  await link.click()
  if (protectedLink) {
    const confirm = app.getByRole('dialog', { name: 'Open Link' })
    await expect(confirm.locator('.link-host')).toHaveText(new URL(url).host)
    await confirm.getByRole('button', { name: 'Cancel' }).click()
    await link.click({ button: 'middle' })
    await confirm.getByRole('button', { name: 'Open', exact: true }).click()
  }
  const page = await popup
  await expect.poll(() => page.url()).toBe(url)
  await page.close()
}

test('an event with a meeting link has a join button, one without has none', async ({ app, user }) => {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const today = ymd(new Date())
  const event = (uid: string, title: string, extra: string) => ics(uid, [`DTSTART;VALUE=DATE:${today}`, `SUMMARY:${title}`, extra])
  await dav.put(`${cal}online.ics`, event('join-1', 'Online', `DESCRIPTION:Dial in: <${ZOOM}>\\nSee you`), 'text/calendar')
  await dav.put(`${cal}room.ics`, event('join-2', 'On site', 'LOCATION:Room 4'), 'text/calendar')
  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  const dialog = app.getByRole('dialog', { name: 'Edit event' })

  await app.locator('.chip', { hasText: 'On site' }).click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('link', { name: /^Join/ })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  await app.locator('.chip', { hasText: 'Online' }).click()
  await expect(dialog).toContainText('acme.zoom.us')
  const title = dialog.getByRole('textbox', { name: 'Title' })
  await title.focus()
  const join = dialog.getByRole('link', { name: 'Join Zoom' })
  await app.keyboard.press('Shift+Tab')
  await app.keyboard.press('Shift+Tab')
  await expect(join).toBeFocused()
  await follow(app, 'Join Zoom', ZOOM)
})

test('an invitation card offers to join, a cancellation does not', async ({ app, user, mailbox }) => {
  const mail = (subject: string, method: string) => rawMessage({
    self: user, subject, from: 'Olga Organizer <organizer@example.test>',
    headers: [`Content-Type: text/calendar; charset=utf-8; method=${method}`],
    body: ['BEGIN:VCALENDAR', 'VERSION:2.0', `METHOD:${method}`, 'BEGIN:VEVENT', `UID:${subject}@example.test`, 'DTSTAMP:20261208T090000Z',
      'DTSTART:20261215T090000Z', `SUMMARY:${subject}`, `X-MICROSOFT-SKYPETEAMSMEETINGURL:${TEAMS}`, 'ORGANIZER:mailto:organizer@example.test', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n')
  })
  const invite = unique('Sync')
  const cancel = unique('Cancelled')
  await appendRaw(mailbox, 'INBOX', [mail(invite, 'REQUEST'), mail(cancel, 'CANCEL')])
  const card = app.getByRole('region', { name: 'Invitation' })

  await openMessage(app, cancel)
  await expect(card.getByRole('heading', { name: cancel })).toBeVisible()
  await expect(card.getByRole('link', { name: /^Join/ })).toHaveCount(0)

  await openMessage(app, invite)
  await expect(card.getByRole('heading', { name: invite })).toBeVisible()
  await follow(app, 'Join Teams', TEAMS, true)
})
