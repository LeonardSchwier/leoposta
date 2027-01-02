import { execFileSync } from 'node:child_process'
import { test, expect, TOKEN } from './fixtures'
import { expectList, specialItem } from './helpers-folders'
import { copied, offlineStatus, withPreviousCopy } from './helpers-offline'
import { openPreferences } from './helpers-actions'

const H = { 'x-leoposta-token': TOKEN }
const imap = (cmd: 'stop-imap' | 'start-imap') => execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' })

test.use({ allowApiErrors: [/api\/idle/] })

test('the header and Preferences > Offline show what is copied, what waits and what could not be sent, and failed changes can be dismissed', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(150_000)
  const base = baseURL!
  const day = (n: number) => new Date(Date.UTC(2024, 0, n, 10))
  await mailbox.seed('INBOX', ['Alpha', 'Bravo', 'Charlie'].map((subject, i) => ({ subject, text: `${subject} text`, date: day(3 - i) })))
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 3)
  await app.reload()
  await expectList(app, ['Alpha', 'Bravo', 'Charlie'])

  await openPreferences(app, 'Offline')
  const card = app.getByTestId('offline-account')
  await expect(card).toContainText(user)
  await expect(app.getByTestId('offline-mail')).toContainText('3 messages in')
  await expect(app.getByTestId('offline-mail')).toContainText('all copied')
  await expect(app.getByTestId('offline-dav')).toContainText('calendars with')
  await expect(app.getByTestId('offline-used')).toContainText('mail ')
  await expect(app.getByTestId('offline-used')).not.toContainText('Nothing copied yet')
  await expect(app.getByTestId('offline-estimate')).toHaveCount(0)
  await expect(app.getByTestId('offline-toolarge')).toHaveCount(0)
  await app.getByTestId('offline-folders').getByText('By folder').click()
  await expect(app.getByTestId('offline-folders')).toContainText('INBOX: 3 of 3 messages')
  await expect(app.getByText('Leoposta does not encrypt it')).toBeVisible()
  await expect(app.getByTestId('offline-pending')).toHaveCount(0)
  await expect(app.getByTestId('offline-failed')).toHaveCount(0)
  await app.getByRole('button', { name: 'Close preferences' }).click()
  await expect(app.getByTestId('offline-line')).toHaveCount(0)

  await withPreviousCopy({ request, base, email: user, messages: 3, imap }, async () => {
    await mailbox.with(async (c) => {
      const lock = await c.getMailboxLock('INBOX')
      try { expect(await c.messageDelete({ subject: 'Bravo' }, { uid: false })).toBe(true) } finally { lock.release() }
    })
  }, async () => {
    await app.reload()
    await expectList(app, ['Alpha', 'Bravo', 'Charlie'])
    await app.locator('.message-row', { hasText: 'Alpha' }).click()
    await expect(app.locator('.message-content')).toContainText('Alpha text')
    await app.locator('.message-row', { hasText: 'Bravo' }).click()
    await expect(app.locator('.message-content')).toContainText('Bravo text')
    await app.keyboard.press('s')
    await expect(app.getByTestId('offline-line')).toHaveText('3 changes wait for the server')
    await openPreferences(app, 'Offline')
    await expect(app.getByTestId('offline-pending')).toHaveText('3 changes')
    await app.getByRole('button', { name: 'Close preferences' }).click()
  })

  await specialItem(app, 'Sent').click()
  await specialItem(app, 'Inbox').click()
  await expect.poll(async () => (await offlineStatus(request, base, user)).changes, { timeout: 30_000 }).toMatchObject({ pending: 0, failed: 2 })
  await expect(app.getByTestId('offline-line')).toHaveText('2 changes could not be sent')

  await openPreferences(app, 'Offline')
  const failed = app.getByTestId('offline-failed')
  await expect(failed).toContainText('Mark or star a message')
  await expect(failed).toContainText('The message is no longer on the server')
  await expect(failed.locator('li')).toHaveCount(2)
  await failed.getByRole('button', { name: 'Dismiss' }).click()
  await expect(app.getByTestId('offline-failed')).toHaveCount(0)
  await app.getByRole('button', { name: 'Sync now' }).click()
  await expect(app.getByTestId('offline-mail')).toContainText('2 messages in')
  await app.getByRole('button', { name: 'Close preferences' }).click()
  await expect(app.getByTestId('offline-line')).toHaveCount(0)
  expect((await offlineStatus(request, base, user)).changes).toEqual({ pending: 0, failed: 0, failedList: [] })
})
