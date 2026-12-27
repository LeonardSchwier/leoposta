import { execFileSync } from 'node:child_process'
import { test, expect, TOKEN } from './fixtures'
import { openCompose, typeRecipients, fillMessage, sendAndClose, newRecipient, waitParsed, envelopesFor } from './helpers-sending'
import { openPreferences } from './helpers-actions'
import { offlineStatus, copied } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }
const stack = (...cmds: string[]) => { for (const cmd of cmds) execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' }) }

test.use({ allowApiErrors: [/api\/send/] })

test('a message sent while the mail servers cannot be reached waits in the backend outbox and is delivered once, with one Sent copy, when it can be reached', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(150_000)
  const base = baseURL!
  const rcpt = await newRecipient()
  const subject = `Queued send ${Date.now()}`
  await mailbox.seed('INBOX', [{ subject: 'Anchor', text: 'Anchor text' }])
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 1)
  await app.reload()

  stack('stop-smtp', 'stop-imap')
  let back = false
  try {
    await openCompose(app)
    await typeRecipients(app, 'to', rcpt.email)
    await fillMessage(app, subject, 'Written while the server was away.')
    await sendAndClose(app)
    await expect(app.getByText(/waits on this computer and is sent when it can be reached/).last()).toBeVisible()
    expect((await offlineStatus(request, base, user)).changes.pending).toBe(1)
    expect(await envelopesFor(subject)).toHaveLength(0)
  } finally {
    stack('start-smtp', 'start-imap')
    back = true
  }
  expect(back).toBe(true)

  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await expect.poll(async () => (await offlineStatus(request, base, user)).changes, { timeout: 30_000 }).toMatchObject({ pending: 0, failed: 0 })
  const [delivered] = await waitParsed(rcpt, 'INBOX')
  expect(delivered.subject).toBe(subject)
  expect(delivered.text).toContain('Written while the server was away.')
  expect(await envelopesFor(subject)).toHaveLength(1)
  const copy = await mailbox.waitFor('Sent', (m) => m.find((x) => x.subject === subject))
  expect(copy.flags).toContain('\\Seen')

  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  expect(await envelopesFor(subject)).toHaveLength(1)
})

test('offline replay reports refused recipients without resending to accepted ones', async ({ app, request, baseURL, user, mailbox }) => {
  const rcpt = await newRecipient()
  const subject = `Partial replay ${Date.now()}`
  await mailbox.seed('INBOX', [{ subject: 'Ready', text: 'Ready' }])
  await request.post(`${baseURL}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, baseURL!, user, 1)
  await app.reload()
  await openPreferences(app, 'Offline')
  await app.getByRole('button', { name: 'Pause' }).click()
  await expect(app.getByRole('button', { name: 'Resume' })).toBeVisible()
  await app.getByRole('button', { name: 'Close preferences' }).click()
  stack('stop-smtp', 'stop-imap')
  try {
    await openCompose(app)
    await typeRecipients(app, 'to', `${rcpt.email}, refused-copy@example.test`)
    await fillMessage(app, subject, 'Queued')
    await sendAndClose(app)
    expect((await offlineStatus(request, baseURL!, user)).changes.pending).toBe(1)
  } finally {
    stack('start-smtp', 'start-imap')
  }
  await request.post(`${baseURL}/api/offline/sync`, { headers: H, data: { email: user } })
  await expect.poll(async () => (await offlineStatus(request, baseURL!, user)).changes.failedList).toContainEqual(expect.objectContaining({ kind: 'send', error: expect.stringContaining('refused-copy@example.test') }))
  await expect(app.getByTestId('toast')).toContainText('Sent, but the server refused refused-copy@example.test')
  await expect(app.getByTestId('toast')).not.toContainText('could not be sent')
  await openPreferences(app, 'Account Health')
  await expect(app.getByTestId('health-changes')).toContainText('Delivery needs attention')
  expect((await waitParsed(rcpt, 'INBOX'))[0].subject).toBe(subject)
  await mailbox.waitFor('Sent', m => m.some(x => x.subject === subject))
  expect(await envelopesFor(subject)).toHaveLength(1)
})
