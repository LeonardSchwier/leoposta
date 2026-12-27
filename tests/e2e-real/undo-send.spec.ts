import { readFileSync } from 'node:fs'
import { dataDir } from './stateDir'
import { test, expect, TOKEN, smtpLog } from './fixtures'
import { openPreferences, toast } from './helpers-actions'
import { newRecipient, openCompose, typeRecipients, fillMessage, waitParsed } from './helpers-sending'
import type { APIRequestContext, Page } from '@playwright/test'

const H = { 'x-leoposta-token': TOKEN }
const sentTo = (address: string, subject: string) => smtpLog().filter((m) => m.to.includes(address) && m.raw.includes(subject)).length

async function setUndo(app: Page, label: string) {
  await openPreferences(app, 'General')
  await app.getByLabel('Undo Send').selectOption({ label })
  await app.getByRole('button', { name: 'Close preferences' }).click()
}
async function compose(app: Page, to: string, subject: string) {
  await openCompose(app)
  await typeRecipients(app, 'to', to)
  await fillMessage(app, subject, 'Text that may be taken back.')
  await app.locator('.modal.compose').getByRole('button', { name: 'Send', exact: true }).click()
  await expect(app.locator('.modal.compose')).toHaveCount(0)
}
const pending = async (request: APIRequestContext, baseURL: string, subject: string) =>
  ((await (await request.get(`${baseURL}/api/scheduled`, { headers: H })).json()).messages as { subject: string, status: string }[])
    .filter((m) => m.subject === subject && m.status === 'pending').length

test('Undo Send: the toast holds the mail back; Undo reopens it unsent, waiting sends it once, Send Now at once, Off sends directly', async ({ app, request, baseURL, mailbox }, testInfo) => {
  const persisted = (subject: string) => {
    const rows: { subject: string }[] = JSON.parse(readFileSync(`${dataDir(testInfo.project.name)}/scheduled.json`, 'utf8'))
    return rows.some((row) => row.subject === subject)
  }
  test.setTimeout(90_000)
  const rcpt = await newRecipient('undo')
  await setUndo(app, '5 seconds')
  expect((await (await request.get(`${baseURL}/api/preferences`, { headers: H })).json()).undoSendSeconds).toBe(5)

  const subject = `Take me back ${Date.now()}`
  await compose(app, rcpt.email, subject)
  await expect(toast(app)).toContainText(`Sending “${subject}” in 5 s`)
  expect(await pending(request, baseURL!, subject)).toBe(1)
  expect(persisted(subject)).toBe(true)
  await toast(app).getByRole('button', { name: 'Undo' }).click()
  const reopened = app.locator('.modal.compose')
  await expect(reopened).toBeVisible()
  await expect(reopened.locator('#compose-subject')).toHaveValue(subject)
  await expect(reopened.locator('#compose-body')).toHaveValue(/Text that may be taken back\./)
  expect(await pending(request, baseURL!, subject)).toBe(0)
  expect(persisted(subject)).toBe(false)
  expect(sentTo(rcpt.email, subject)).toBe(0)
  await expect.poll(async () => (await mailbox.messages('Drafts')).filter((m) => m.subject === subject).length).toBe(1)

  await reopened.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(toast(app)).toContainText('in 5 s')
  await expect.poll(() => sentTo(rcpt.email, subject), { timeout: 15_000 }).toBe(1)
  expect((await waitParsed(rcpt, 'INBOX')).filter((m) => m.subject === subject)).toHaveLength(1)
  await expect.poll(async () => (await mailbox.messages('Drafts')).filter((m) => m.subject === subject).length).toBe(0)

  const closed = `Closed after Undo ${Date.now()}`
  await compose(app, rcpt.email, closed)
  await toast(app).getByRole('button', { name: 'Undo' }).click()
  await expect(reopened).toBeVisible()
  await reopened.getByRole('button', { name: 'Close compose (Esc)' }).click()
  await app.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click()
  await expect(reopened).toHaveCount(0)
  await expect.poll(async () => (await mailbox.messages('Drafts')).filter((m) => m.subject === closed).length).toBe(0)
  expect(sentTo(rcpt.email, closed)).toBe(0)

  await setUndo(app, '30 seconds')
  const now = `Right now ${Date.now()}`
  await compose(app, rcpt.email, now)
  const before = Date.now()
  await toast(app).getByRole('button', { name: 'Send Now' }).click()
  await expect(toast(app)).toHaveText(/^\s*Sent\s*$/)
  await expect.poll(() => sentTo(rcpt.email, now), { timeout: 15_000 }).toBe(1)
  expect(Date.now() - before).toBeLessThan(20_000)

  await setUndo(app, 'Off')
  const direct = `Directly ${Date.now()}`
  await compose(app, rcpt.email, direct)
  await expect.poll(() => sentTo(rcpt.email, direct), { timeout: 10_000 }).toBe(1)
  await expect(toast(app).getByRole('button', { name: 'Undo' })).toHaveCount(0)
})
