import { test, expect, TOKEN } from './fixtures'
import { settled } from './settled'
import { newRecipient, openCompose, typeRecipients, fillMessage, waitSeeded, waitParsed, envelopesFor, unique } from './helpers-sending'
import { row } from './helpers-actions'
import type { APIRequestContext } from '@playwright/test'

const H = { 'x-leoposta-token': TOKEN }
const scheduledList = async (request: APIRequestContext, baseURL: string) =>
  (await (await request.get(`${baseURL}/api/scheduled`, { headers: H })).json()).messages as { id: string, subject: string, status: string, lastError: string | null }[]
const openScheduled = async (app: import('@playwright/test').Page) => {
  await app.locator('.sidebar .folder-item', { hasText: 'Scheduled' }).click()
  await expect(app.getByRole('dialog', { name: 'Scheduled mail' })).toBeVisible()
}

test('a recipient the server refuses is reported after sending; the others get the mail', async ({ app }) => {
  const rcpt = await newRecipient()
  const subject = unique('Partly refused')
  await openCompose(app)
  await waitSeeded(app)
  await typeRecipients(app, 'to', `${rcpt.email}, refused-ghost@example.test`)
  await fillMessage(app, subject, 'Only one of you will read this.')
  await app.locator('.modal.compose').getByRole('button', { name: 'Send', exact: true }).click()
  await expect(app.getByTestId('toast')).toContainText('Sent, but the server refused: refused-ghost@example.test')
  const [m] = await waitParsed(rcpt, 'INBOX')
  expect(m.subject).toBe(subject)
  const envelopes = await envelopesFor(subject)
  expect(envelopes).toHaveLength(1)
  expect(envelopes[0].to).toEqual([rcpt.email])
})

test('Scheduled panel: Cancel stops a pending mail; a failed one is fixed in Compose and sent', async ({ app, request, baseURL }) => {
  test.setTimeout(150_000)
  const rcpt = await newRecipient()
  const pending = unique('Next week')
  const broken = unique('Bounced')
  const send = (data: Record<string, unknown>) => request.post(`${baseURL}/api/send`, { headers: H, data })
  expect((await send({ to: [rcpt.email], subject: pending, body: 'Later.', scheduled: new Date(Date.now() + 7 * 86_400_000).toISOString() })).status()).toBe(200)
  expect((await send({ to: ['refused-typo@example.test'], cc: [], subject: broken, body: 'The text to keep.', scheduled: new Date().toISOString() })).status()).toBe(200)
  await expect.poll(async () => (await scheduledList(request, baseURL!)).find((x) => x.subject === broken)?.status, { timeout: 75_000, intervals: [2000] }).toBe('failed')

  await openScheduled(app)
  const dialog = app.getByRole('dialog', { name: 'Scheduled mail' })
  const pendingItem = dialog.getByTestId('scheduled-item').filter({ hasText: pending })
  const brokenItem = dialog.getByTestId('scheduled-item').filter({ hasText: broken })
  await expect(pendingItem).toHaveAttribute('data-status', 'pending')
  await expect(brokenItem).toHaveAttribute('data-status', 'failed')
  await expect(brokenItem).toContainText('550')

  app.once('dialog', (d) => d.accept())
  await pendingItem.getByRole('button', { name: `Cancel "${pending}"` }).click()
  await expect(pendingItem).toHaveCount(0)
  expect((await scheduledList(request, baseURL!)).some((x) => x.subject === pending)).toBe(false)

  await brokenItem.getByRole('button', { name: `Edit "${broken}"` }).click()
  const compose = app.locator('.modal.compose')
  await expect(compose).toBeVisible()
  await waitSeeded(app)
  await expect(compose.locator('#compose-subject')).toHaveValue(broken)
  await expect(compose.locator('#compose-body')).toHaveValue(/The text to keep\./)
  await expect(compose.locator('#compose-to')).toHaveValue(/refused-typo@example\.test/)
  await compose.locator('#compose-to').fill('')
  await typeRecipients(app, 'to', rcpt.email)
  await compose.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(compose).toHaveCount(0)
  const [m] = await waitParsed(rcpt, 'INBOX')
  expect(m.subject).toBe(broken)
  expect(m.text).toContain('The text to keep.')
  expect((await envelopesFor(broken)).map((e) => e.to)).toEqual([[rcpt.email]])
  await expect.poll(async () => (await scheduledList(request, baseURL!)).some((x) => x.subject === broken)).toBe(false)
})

test.describe('offline', () => {
  test.use({ allowApiErrors: [[/ERR_INTERNET_DISCONNECTED/, /Failed to fetch/, /Failed to load/], { scope: 'test' }] })
test('Outbox → Edit keeps the scheduled time of a queued mail', async ({ app, context }) => {
  const rcpt = await newRecipient()
  const subject = unique('Edit queued scheduled')
  await openCompose(app)
  await waitSeeded(app)
  await typeRecipients(app, 'to', rcpt.email)
  await fillMessage(app, subject, 'Later.')
  const at = new Date(Date.now() + 7 * 86_400_000)
  const pad = (n: number) => String(n).padStart(2, '0')
  await app.getByRole('button', { name: 'Schedule send' }).click()
  await app.getByLabel('Schedule date').fill(`${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`)
  await app.getByLabel('Schedule time').fill(`${pad(at.getHours())}:${pad(at.getMinutes())}`)
  await app.locator('.schedule-panel').getByRole('button', { name: 'Schedule', exact: true }).click()
  const compose = app.locator('.modal.compose')
  const badge = await compose.locator('.schedule-badge').innerText()
  await context.setOffline(true)
  await compose.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(app.locator('.queue-badge')).toContainText('1 queued')

  await app.locator('.queue-badge').click()
  await app.getByRole('dialog', { name: 'Unsent messages' }).getByRole('button', { name: `Edit "${subject}"` }).click()
  await waitSeeded(app)
  await expect(compose.locator('.schedule-badge')).toHaveText(badge)
  await context.setOffline(false)
  await settled(app)
  expect(await envelopesFor(subject)).toHaveLength(0)
})
test('Outbox → Edit: back online the old version is not sent; the edited one is sent once', async ({ app, context }) => {
  const rcpt = await newRecipient()
  const subject = unique('Edit queued')
  await openCompose(app)
  await waitSeeded(app)
  await typeRecipients(app, 'to', rcpt.email)
  await fillMessage(app, subject, 'Old text.')
  await context.setOffline(true)
  await app.locator('.modal.compose').getByRole('button', { name: 'Send', exact: true }).click()
  await expect(app.locator('.queue-badge')).toContainText('1 queued')

  await app.locator('.queue-badge').click()
  const outbox = app.getByRole('dialog', { name: 'Unsent messages' })
  await outbox.getByRole('button', { name: `Edit "${subject}"` }).click()
  const compose = app.locator('.modal.compose')
  await waitSeeded(app)
  await expect(compose.locator('#compose-subject')).toHaveValue(subject)
  await expect(compose.locator('#compose-body')).toHaveValue(/Old text\./)

  await context.setOffline(false)
  await settled(app)
  expect(await envelopesFor(subject)).toHaveLength(0)

  await compose.locator('#compose-body').fill('New text.')
  await compose.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(compose).toHaveCount(0)
  const [m] = await waitParsed(rcpt, 'INBOX')
  expect(m.text?.trim()).toBe('New text.')
  await expect(app.locator('.queue-badge')).toHaveCount(0)
  await settled(app)
  expect(await envelopesFor(subject)).toHaveLength(1)
})
})

test('the right-click menu works from the keyboard: arrows to Archive, Enter archives on the server', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Keyboard menu' }, { subject: 'Other' }])
  await app.reload()
  await row(app, 'Keyboard menu').click({ button: 'right' })
  const menu = app.getByRole('menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem').first()).toBeFocused()
  for (let i = 0; i < 12; i++) {
    if ((await app.evaluate(() => document.activeElement?.textContent?.trim() ?? '')).endsWith('Archive')) break
    await app.keyboard.press('ArrowDown')
  }
  await expect(menu.getByRole('menuitem', { name: /Archive$/ })).toBeFocused()
  await app.keyboard.press('Enter')
  await expect(menu).toHaveCount(0)
  await mailbox.waitFor('Archive', (m) => m.some((x) => x.subject === 'Keyboard menu'))
  await row(app, 'Other').click({ button: 'right' })
  await expect(menu).toBeVisible()
  await app.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(row(app, 'Other')).toBeVisible()
})
