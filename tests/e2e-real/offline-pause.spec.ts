import { test, expect, TOKEN } from './fixtures'
import { copied, offlineStatus } from './helpers-offline'
import { openPreferences } from './helpers-actions'

const H = { 'x-leoposta-token': TOKEN }

test.use({ allowApiErrors: [/api\/idle/] })

test('Pause in Preferences > Offline stops the copy of new mail, Resume copies it', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(120_000)
  const base = baseURL!
  await mailbox.seed('INBOX', [{ subject: 'Alpha', text: 'Alpha text', date: new Date(Date.UTC(2024, 0, 1, 10)) }])
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 1)

  await openPreferences(app, 'Offline')
  await app.getByRole('button', { name: 'Pause' }).click()
  await expect(app.getByRole('button', { name: 'Resume' })).toBeVisible()
  await expect(app.getByTestId('offline-mail')).toContainText('Paused: 1 of 1 messages copied')
  await expect(app.getByRole('button', { name: 'Sync now' })).toBeDisabled()

  await mailbox.seed('INBOX', [{ subject: 'Bravo', text: 'Bravo text', date: new Date(Date.UTC(2024, 0, 2, 10)) }])
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await expect.poll(async () => (await offlineStatus(request, base, user)).state).toBe('idle')
  const held = await offlineStatus(request, base, user)
  expect(held.messages).toBe(1)
  expect((held as unknown as { paused: string }).paused).toBe('user')

  await app.getByRole('button', { name: 'Resume' }).click()
  await copied(request, base, user, 2)
  await expect(app.getByTestId('offline-mail')).toContainText('2 messages in')
  await expect(app.getByRole('button', { name: 'Pause' })).toBeVisible()
})
