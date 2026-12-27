import { test, expect, TOKEN } from './fixtures'
import { copied, offlineStatus } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }

test.use({ allowApiErrors: [/api\/idle/] })

test('a later copy pass brings in new mail, flag changes and removals through QRESYNC against a real Dovecot', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(120_000)
  const base = baseURL!
  const day = (n: number) => new Date(Date.UTC(2024, 0, n, 10))
  await mailbox.seed('INBOX', ['Alpha', 'Bravo', 'Charlie'].map((subject, i) => ({ subject, text: `${subject} text`, date: day(i + 1) })))
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 3)

  await mailbox.with(async (c) => {
    const lock = await c.getMailboxLock('INBOX')
    try {
      await c.messageDelete({ subject: 'Bravo' }, { uid: false })
      await c.messageFlagsAdd({ subject: 'Alpha' }, ['\\Flagged'], { uid: false })
    } finally { lock.release() }
  })
  await mailbox.seed('INBOX', [{ subject: 'Delta', text: 'Delta text', date: day(4) }])
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 3)

  const status = (await offlineStatus(request, base, user)) as unknown as { resynced: number }
  expect(status.resynced).toBeGreaterThanOrEqual(1)
  await app.reload()
  await expect(app.locator('.message-row .message-subject')).toHaveText(['Delta', 'Charlie', 'Alpha'])
  expect((await mailbox.messages('INBOX')).map(m => m.subject).sort()).toEqual(['Alpha', 'Charlie', 'Delta'])
})
