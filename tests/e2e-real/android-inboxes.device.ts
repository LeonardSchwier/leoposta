import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { Mailbox, IMAP_PORT } from './fixtures'
import { requireDeviceStack, runDevice } from './android-device'

test('Android All Inboxes keeps equal UIDs separate when starring the older message and reading the newer one', async () => {
  requireDeviceStack()
  const run = randomBytes(8).toString('hex')
  const one = new Mailbox(`one-${run}@example.test`)
  const two = new Mailbox(`two-${run}@example.test`)
  const older = 'Older ' + run
  const newer = 'Newer ' + run
  const archived = 'Archived ' + run
  await one.seed('INBOX', [{ subject: older, text: 'First body ' + run, date: new Date('2026-01-01T12:00:00Z') }])
  await one.createFolder('Archive')
  await one.seed('Archive', [{ subject: archived, text: 'Archive body ' + run }])
  await two.seed('INBOX', [{ subject: newer, text: 'Second body ' + run, date: new Date('2026-01-02T12:00:00Z') }])

  const uid = (await one.messages('INBOX'))[0]?.uid
  expect(uid).toBeGreaterThan(0)
  async function checkArchive() {
    const messages = await one.messages('Archive')
    expect(messages).toMatchObject([{ uid, subject: archived }])
    expect(messages[0].flags).not.toContain('\\Seen')
    expect(messages[0].flags).not.toContain('\\Flagged')
  }
  async function checkInbox(box: Mailbox, subject: string, seen: boolean, flagged: boolean) {
    const messages = await box.messages('INBOX')
    expect(messages).toMatchObject([{ uid, subject }])
    expect(messages[0].flags.includes('\\Seen')).toBe(seen)
    expect(messages[0].flags.includes('\\Flagged')).toBe(flagged)
  }
  await checkInbox(one, older, false, false)
  await checkInbox(two, newer, false, false)
  await checkArchive()

  const output = await runDevice({
    name: 'CombinedInboxTest', provider: IMAP_PORT, port: 'tcp:19997', certificate: 'inboxCert',
    args: ['-e', 'inboxRun', run]
  })
  expect(output).toContain('Inbox ownership verified ' + run)
  expect(output).toContain('Account colors verified ' + run)
  expect(output).toContain('Folder switch kept both messages unread ' + run)
  await checkInbox(one, older, false, true)
  await checkInbox(two, newer, true, false)
  await checkArchive()
})
