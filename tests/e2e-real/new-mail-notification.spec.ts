import type { Page } from '@playwright/test'
import { test, expect, TOKEN, accountBody, type Mailbox } from './fixtures'
import { openPreferences } from './helpers-actions'
import { newRecipient, unique } from './helpers-sending'

const H = { 'x-leoposta-token': TOKEN }

interface Shown { title: string, body: string }

async function stubNotifications(page: Page, answer: 'granted' | 'denied') {
  await page.addInitScript((permission) => {
    const shown: { title: string, body: string, click: () => void }[] = []
    class Recorded {
      static permission = permission
      static async requestPermission() { return permission }
      onclick: (() => void) | null = null
      constructor(title: string, options: { body: string }) {
        shown.push({ title, body: options.body, click: () => this.onclick?.() })
      }
      close() {}
    }
    Object.defineProperty(window, 'Notification', { value: Recorded, configurable: true })
    Object.defineProperty(window, '__shown', { value: shown })
  }, answer)
}

const shown = (page: Page): Promise<Shown[]> =>
  page.evaluate(() => (window as unknown as { __shown: Shown[] }).__shown.map(({ title, body }) => ({ title, body })))

const click = (page: Page, body: string) =>
  page.evaluate((wanted) => (window as unknown as { __shown: { body: string, click: () => void }[] }).__shown.find((n) => n.body === wanted)!.click(), body)

async function untilWatched(page: Page, mailbox: Mailbox, folder: string) {
  const probe = unique(`Probe ${folder}`)
  let n = 0
  await expect.poll(async () => {
    await mailbox.seed(folder, [{ subject: `${probe} ${n++}` }])
    return (await shown(page)).some((s) => s.body.startsWith(probe))
  }, { timeout: 30_000, intervals: [1500] }).toBe(true)
}

const enableSwitch = (page: Page) => page.getByTestId('notification-settings').getByRole('checkbox', { name: 'Notify me about new mail' })
const closePreferences = (page: Page) => page.getByRole('button', { name: 'Close preferences' }).click()

test('new mail is announced for the chosen folders of every account, and a click opens it', async ({ app, request, baseURL, mailbox, user }) => {
  test.setTimeout(120_000)
  const second = await newRecipient('second')
  expect((await request.post(`${baseURL}/api/accounts`, { headers: H, data: accountBody(second.email) })).status()).toBe(200)
  await mailbox.createFolder('Work')
  const work = (await mailbox.folders()).find((f) => f.path.endsWith('Work'))!.path
  const before = unique('Already there')
  await mailbox.seed('INBOX', [{ subject: before }])
  await stubNotifications(app, 'granted')
  await app.reload()

  await openPreferences(app, 'General')
  await expect(enableSwitch(app)).not.toBeChecked()
  await enableSwitch(app).check()
  await expect.poll(async () => (await (await request.get(`${baseURL}/api/new-mail/settings`, { headers: H })).json()).enabled).toBe(true)
  await closePreferences(app)
  await untilWatched(app, mailbox, 'INBOX')
  await untilWatched(app, second, 'INBOX')

  const unchosen = unique('Unchosen')
  const lunch = unique('Lunch on Friday')
  await mailbox.seed('Work', [{ subject: unchosen }])
  await mailbox.seed('INBOX', [{ from: 'Anna Example <anna@example.test>', subject: lunch }])
  await expect.poll(async () => (await shown(app)).find((s) => s.body === lunch)?.title, { timeout: 20_000 }).toBe('Anna Example')
  expect((await shown(app)).filter((s) => s.body === before || s.body === unchosen)).toEqual([])

  await openPreferences(app, 'General')
  const folders = app.getByTestId('notification-settings').locator('details').filter({ hasText: user })
  await folders.locator('summary').click()
  await folders.getByRole('checkbox', { name: 'Work' }).check()
  await expect.poll(async () => (await (await request.get(`${baseURL}/api/new-mail/settings`, { headers: H })).json()).folders[user]).toEqual(['INBOX', work])
  await closePreferences(app)
  await untilWatched(app, mailbox, 'Work')

  const report = unique('Report for work')
  await mailbox.seed('Work', [{ subject: report }])
  await expect.poll(async () => (await shown(app)).some((s) => s.body === report), { timeout: 20_000 }).toBe(true)

  const other = unique('For the second account')
  await second.seed('INBOX', [{ subject: other }])
  await expect.poll(async () => (await shown(app)).some((s) => s.body === other), { timeout: 20_000 }).toBe(true)
  await click(app, other)
  await expect(app.locator('.message-row').filter({ hasText: other })).toBeVisible()
  await click(app, report)
  await expect(app.locator('.message-row').filter({ hasText: report })).toBeVisible()
  await expect(app.locator('.message-row').filter({ hasText: other })).toHaveCount(0)

  await app.reload()
  await untilWatched(app, mailbox, 'Work')

  await openPreferences(app, 'General')
  const streamClosed = app.waitForEvent('requestfailed', (r) => r.url().includes('/api/new-mail/stream'))
  await enableSwitch(app).uncheck()
  await streamClosed
  await expect.poll(async () => (await (await request.get(`${baseURL}/api/new-mail/settings`, { headers: H })).json()).enabled).toBe(false)
  await closePreferences(app)
  const count = (await shown(app)).length
  const silent = unique('After switching off')
  await app.locator('.sidebar .folder-item', { hasText: 'Inbox' }).first().click()
  await mailbox.seed('INBOX', [{ subject: silent }])
  await expect(app.locator('.message-row').filter({ hasText: silent })).toBeVisible({ timeout: 20_000 })
  expect((await shown(app)).length).toBe(count)
})

test('a blocked permission leaves the switch off and says what to do', async ({ app, request, baseURL }) => {
  await stubNotifications(app, 'denied')
  await app.reload()
  await openPreferences(app, 'General')
  await enableSwitch(app).click()
  await expect(app.getByTestId('notification-settings').getByRole('alert')).toContainText('blocked')
  await expect(enableSwitch(app)).not.toBeChecked()
  expect((await (await request.get(`${baseURL}/api/new-mail/settings`, { headers: H })).json()).enabled).toBe(false)
})
