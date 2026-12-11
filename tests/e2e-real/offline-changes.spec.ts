import { execFileSync } from 'node:child_process'
import { test, expect, TOKEN, mbox } from './fixtures'
import { expectList, specialItem } from './helpers-folders'
import { copied, offlineStatus } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }
const SAVED = 'Saved on this computer. It will reach the server when it can be reached.'
const imap = (cmd: 'stop-imap' | 'start-imap') => execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' })

test.use({ allowApiErrors: [/api\/idle/] })

test('changes made with the mail server stopped reach it once, in order, when it is back; a mail another client deleted meanwhile is reported (read and star both)', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(150_000)
  const base = baseURL!
  const day = (n: number) => new Date(Date.UTC(2024, 0, n, 10))
  await mailbox.createFolder('Archive')
  await mailbox.createFolder('Trash')
  await mailbox.seed('INBOX', ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'].map((subject, i) => ({ subject, text: `${subject} text`, date: day(6 - i) })))
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 6)
  await app.reload()
  await expectList(app, ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'])

  imap('stop-imap')
  let serverBack = false
  try {
    await app.reload()
    await expectList(app, ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'])
    const row = (subject: string) => app.locator('.message-row', { hasText: subject })

    await row('Alpha').click()
    await expect(app.locator('.message-content')).toContainText('Alpha text')

    await row('Bravo').click()
    await expect(app.locator('.message-content')).toContainText('Bravo text')
    await app.keyboard.press('s')
    await expect(app.getByText(SAVED).last()).toBeVisible()

    await row('Charlie').click()
    await expect(app.locator('.message-content')).toContainText('Charlie text')
    await app.keyboard.press('a')
    await expectList(app, ['Alpha', 'Bravo', 'Delta', 'Echo', 'Foxtrot'])

    await row('Delta').click()
    await expect(app.locator('.message-content')).toContainText('Delta text')
    await app.keyboard.press('d')
    await expectList(app, ['Alpha', 'Bravo', 'Echo', 'Foxtrot'])

    await row('Echo').click()
    await expect(app.locator('.message-content')).toContainText('Echo text')
    await app.keyboard.press('s')

    expect((await offlineStatus(request, base, user)).changes.pending).toBeGreaterThanOrEqual(6)
  } finally {
    imap('start-imap')
    serverBack = true
  }
  expect(serverBack).toBe(true)

  const inbox = await mailbox.messages('INBOX')
  expect(inbox.map((m) => m.subject).sort()).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'])
  expect(inbox.every((m) => !m.flags.includes('\\Seen'))).toBe(true)
  await mailbox.with(async (c) => {
    const lock = await c.getMailboxLock('INBOX')
    try { await c.messageDelete({ subject: 'Echo' }, { uid: false }) } finally { lock.release() }
  })

  await specialItem(app, 'Sent').click()
  await specialItem(app, 'Inbox').click()
  await expect.poll(async () => (await offlineStatus(request, base, user)).changes, { timeout: 30_000 }).toMatchObject({ pending: 0, failed: 2 })

  const status = await offlineStatus(request, base, user)
  const gone = 'The message is no longer on the server'
  expect(status.changes.failedList.map((f) => [f.kind, f.folder, f.error])).toEqual([['flags', 'INBOX', gone], ['flags', 'INBOX', gone]])

  const after = Object.fromEntries((await mailbox.messages('INBOX')).map((m) => [m.subject, m.flags]))
  expect(Object.keys(after).sort()).toEqual(['Alpha', 'Bravo', 'Foxtrot'])
  expect(after.Alpha).toContain('\\Seen')
  expect(after.Bravo).toEqual(expect.arrayContaining(['\\Seen', '\\Flagged']))
  expect(after.Foxtrot).not.toContain('\\Seen')
  expect((await mailbox.messages('Archive')).map((m) => m.subject)).toEqual(['Charlie'])
  expect((await mailbox.messages('Trash')).map((m) => m.subject)).toEqual(['Delta'])
  expect(mbox('Archive')).toBeTruthy()

  await app.reload()
  await expectList(app, ['Alpha', 'Bravo', 'Foxtrot'])
  await expect(app.getByText('Offline — showing the copy on this computer')).toHaveCount(0)
})
