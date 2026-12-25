import { test, expect, TOKEN } from './fixtures'
import { newRecipient, waitSeeded, waitParsed, envelopesFor, unique } from './helpers-sending'
import type { APIRequestContext } from '@playwright/test'

const H = { 'x-leoposta-token': TOKEN }
const scheduledList = async (request: APIRequestContext, baseURL: string) =>
  (await (await request.get(`${baseURL}/api/scheduled`, { headers: H })).json()).messages as { id: string, subject: string, status: string }[]

test('Scheduled panel: Edit takes a waiting mail back; the changed version is sent once', async ({ app, request, baseURL }) => {
  const rcpt = await newRecipient()
  const subject = unique('Edit before it goes')
  const at = new Date(Date.now() + 7 * 86_400_000).toISOString()
  const sent = await request.post(`${baseURL}/api/send`, { headers: H, data: { to: [rcpt.email], subject, body: 'First wording.', scheduled: at } })
  expect(sent.status()).toBe(200)

  await app.locator('.sidebar .folder-item', { hasText: 'Scheduled' }).click()
  const dialog = app.getByRole('dialog', { name: 'Scheduled mail' })
  await dialog.getByRole('button', { name: `Edit "${subject}"` }).click()
  const compose = app.locator('.modal.compose')
  await expect(compose).toBeVisible()
  await waitSeeded(app)
  await expect(compose.locator('#compose-body')).toHaveValue(/First wording\./)
  expect((await scheduledList(request, baseURL!)).some((x) => x.subject === subject)).toBe(false)
  await compose.locator('#compose-body').fill('Second wording.')
  await expect(compose.locator('.schedule-badge')).toContainText('Scheduled:')
  await compose.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(compose).toHaveCount(0)
  const waiting = (await (await request.get(`${baseURL}/api/scheduled`, { headers: H })).json()).messages.filter((x: { subject: string }) => x.subject === subject)
  expect(waiting).toMatchObject([{ status: 'pending', scheduled: at }])
  expect(await envelopesFor(subject)).toHaveLength(0)

  await app.locator('.sidebar .folder-item', { hasText: 'Scheduled' }).click()
  await dialog.getByRole('button', { name: `Edit "${subject}"` }).click()
  await waitSeeded(app)
  await compose.getByRole('button', { name: 'Clear scheduled time' }).click()
  await compose.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(compose).toHaveCount(0)
  const [m] = await waitParsed(rcpt, 'INBOX')
  expect(m.subject).toBe(subject)
  expect(m.text).toContain('Second wording.')
  expect((await envelopesFor(subject))).toHaveLength(1)
})
