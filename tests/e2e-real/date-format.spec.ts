import { test, expect, TOKEN } from './fixtures'
import { openPreferences } from './helpers-actions'

test.use({ timezoneId: 'Europe/Berlin', locale: 'en-US' })

test('the reading pane shows Cc, and dates follow the format chosen in Preferences, defaulting to this computer', async ({ app, mailbox, request, baseURL }) => {
  await mailbox.seed('INBOX', [{ subject: 'With copy', text: 'Hello', cc: ['anna@example.test', 'ben@example.test'], date: new Date(Date.UTC(2024, 2, 5, 14, 7, 9)) }, { subject: 'No copy', text: 'Hi', date: new Date(Date.UTC(2024, 2, 4, 9, 0, 0)) }])
  await app.reload()
  const header = app.locator('.message-view .message-meta')
  await app.locator('.message-row').filter({ hasText: 'With copy' }).locator('.message-subject').click()
  await expect(header.getByTestId('header-cc')).toHaveText('Cc: anna@example.test, ben@example.test')
  const order = await header.locator('span').allTextContents()
  expect(order.findIndex((t) => t.startsWith('To:'))).toBeLessThan(order.findIndex((t) => t.startsWith('Cc:')))
  const system = await app.evaluate(() => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(Date.UTC(2024, 2, 5, 14, 7, 9))))
  await expect(header.locator('.date')).toHaveText(system)

  await app.locator('.message-row').filter({ hasText: 'No copy' }).locator('.message-subject').click()
  await expect(header.getByTestId('header-cc')).toHaveCount(0)

  await openPreferences(app, 'General')
  const saved = app.waitForResponse((r) => r.url().endsWith('/api/preferences') && r.request().method() === 'PUT' && r.ok())
  await app.getByLabel('Format').selectOption('de-DE')
  await saved
  expect((await (await request.get(`${baseURL}/api/preferences`, { headers: { 'x-leoposta-token': TOKEN } })).json()).dateLocale).toBe('de-DE')
  await app.getByRole('button', { name: 'Close preferences' }).click()
  await app.locator('.message-row').filter({ hasText: 'With copy' }).locator('.message-subject').click()
  await expect(header.locator('.date')).toHaveText('05.03.2024, 15:07')
  await app.reload()
  await app.locator('.message-row').filter({ hasText: 'With copy' }).locator('.message-subject').click()
  await expect(header.locator('.date')).toHaveText('05.03.2024, 15:07')
  await expect(app.locator('.message-row').filter({ hasText: 'With copy' })).toContainText('2024')
})
