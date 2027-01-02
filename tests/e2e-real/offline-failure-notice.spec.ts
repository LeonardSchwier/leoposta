import { execFileSync } from 'node:child_process'
import { test, expect, TOKEN } from './fixtures'
import { expectList, specialItem } from './helpers-folders'
import { copied, offlineStatus, withPreviousCopy } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }
const imap = (cmd: 'stop-imap' | 'start-imap') => execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' })

test.use({ allowApiErrors: [/api\/idle/] })

test('a queued change the server refuses shows a notice with the reason that opens Preferences > Offline', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(150_000)
  const base = baseURL!
  const day = (n: number) => new Date(Date.UTC(2024, 0, n, 10))
  await mailbox.seed('INBOX', ['Alpha', 'Bravo'].map((subject, i) => ({ subject, text: `${subject} text`, date: day(2 - i) })))
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 2)
  await app.reload()
  await expectList(app, ['Alpha', 'Bravo'])

  await withPreviousCopy({ request, base, email: user, messages: 2, imap }, async () => {
    await mailbox.with(async (c) => {
      const lock = await c.getMailboxLock('INBOX')
      try { expect(await c.messageDelete({ subject: 'Bravo' }, { uid: false })).toBe(true) } finally { lock.release() }
    })
  }, async () => {
    await app.reload()
    await expectList(app, ['Alpha', 'Bravo'])
    await app.locator('.message-row', { hasText: 'Bravo' }).click()
    await expect(app.locator('.message-content')).toContainText('Bravo text')
    await app.keyboard.press('s')
    await expect(app.getByTestId('offline-line')).toHaveText('2 changes wait for the server')
  })

  await specialItem(app, 'Sent').click()
  await specialItem(app, 'Inbox').click()
  await expect.poll(async () => (await offlineStatus(request, base, user)).changes, { timeout: 30_000 }).toMatchObject({ pending: 0, failed: 2 })

  const toast = app.getByTestId('toast')
  await expect(toast).toContainText('2 changes could not be sent. Mark or star a message in INBOX: The message is no longer on the server')
  await toast.getByRole('button', { name: 'Open Offline preferences' }).click()
  const dialog = app.getByRole('dialog', { name: 'Preferences' })
  await expect(dialog.getByRole('tab', { name: 'Offline', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(app.getByTestId('offline-failed')).toContainText('The message is no longer on the server')
  await expect(app.getByTestId('offline-failed').locator('li')).toHaveCount(2)
  await app.getByTestId('offline-failed').getByRole('button', { name: 'Dismiss' }).click()
  await expect(app.getByTestId('offline-failed')).toHaveCount(0)
})
