import { execFileSync } from 'node:child_process'
import type { Page } from '@playwright/test'
import { test, expect, TOKEN, smtpLog } from './fixtures'
import { copied, offlineStatus } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }
const SAVED = 'Saved on this computer. It will reach the server when it can be reached.'
const imap = (cmd: 'stop-imap' | 'start-imap') => execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' })
const compose = (page: Page) => page.locator('.modal.compose')

test.use({ allowApiErrors: [/api\/idle/] })

test('Save Draft with the mail server stopped closes the window, says it is saved here, and the draft reaches Drafts once when the server is back', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(150_000)
  const base = baseURL!
  await mailbox.seed('INBOX', [{ subject: 'Anchor', text: 'Anchor text' }])
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 1)
  await app.reload()

  imap('stop-imap')
  let back = false
  try {
    await app.reload()
    await app.locator('.compose-btn').click()
    await expect(compose(app)).toBeVisible()
    await compose(app).locator('#compose-to').fill('alice@example.test')
    await compose(app).locator('#compose-subject').fill('Offline plan')
    await compose(app).locator('#compose-body').fill('written without a server')
    await compose(app).getByRole('button', { name: 'Save Draft' }).click()
    await expect(compose(app)).toHaveCount(0)
    await expect(app.getByText(SAVED).last()).toBeVisible()
    expect((await offlineStatus(request, base, user)).changes.pending).toBe(1)
  } finally {
    imap('start-imap')
    back = true
  }
  expect(back).toBe(true)

  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await expect.poll(async () => (await offlineStatus(request, base, user)).changes, { timeout: 30_000 }).toMatchObject({ pending: 0, failed: 0 })
  const [d] = await mailbox.waitFor('Drafts', (m) => (m.length === 1 ? m : null))
  expect(d.subject).toBe('Offline plan')
  expect(d.flags).toEqual(expect.arrayContaining(['\\Draft', '\\Seen']))
  expect(d.source).toContain('written without a server')
  expect(smtpLog().some((e) => e.raw.includes('Offline plan'))).toBe(false)

  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  expect((await mailbox.messages('Drafts')).length).toBe(1)
})

test('replaying an offline replacement leaves one updated draft across syncs', async ({ app, request, baseURL, user, mailbox }) => {
  const sync = () => request.post(`${baseURL}/api/offline/sync`, { headers: H, data: { email: user } })
  await mailbox.createFolder('Drafts')
  await mailbox.seed('Drafts', [{ subject: 'Initial plan', text: 'Original', flags: ['\\Draft', '\\Seen'] }])
  await sync()
  await copied(request, baseURL!, user, 1)
  await app.reload()
  await app.locator('.sidebar .folder-item', { hasText: 'Drafts' }).click()
  await app.locator('.message-row .message-subject', { hasText: 'Initial plan' }).click()
  await compose(app).locator('#compose-subject').fill('Revised plan')
  imap('stop-imap')
  try {
    await compose(app).getByRole('button', { name: 'Save Draft' }).click()
    await expect(app.getByText(SAVED).last()).toBeVisible()
  } finally {
    imap('start-imap')
  }
  await sync()
  await expect.poll(async () => (await offlineStatus(request, baseURL!, user)).changes.pending).toBe(0)
  await sync()
  await copied(request, baseURL!, user, 1)
  expect((await mailbox.messages('Drafts')).map(m => m.subject)).toEqual(['Revised plan'])
})
