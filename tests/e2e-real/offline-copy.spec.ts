import fs from 'node:fs'
import path from 'node:path'
import { test, expect, TOKEN, mbox, type Mailbox } from './fixtures'
import { dataDir } from './stateDir'
import { folderButton } from './helpers-folders'
import { offlineStatus as status, copied } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }

function emlFiles(project: string): string[] {
  const root = path.join(dataDir(project), 'offline')
  if (!fs.existsSync(root)) return []
  const out: string[] = []
  for (const acct of fs.readdirSync(root)) {
    const mail = path.join(root, acct, 'mail')
    if (!fs.existsSync(mail)) continue
    for (const f of fs.readdirSync(mail)) for (const e of fs.readdirSync(path.join(mail, f))) out.push(path.join(mail, f, e))
  }
  return out
}

async function seedMany(mailbox: Mailbox, folder: string, n: number, tag: string) {
  await mailbox.seed(folder, Array.from({ length: n }, (_, i) => ({
    subject: `${tag} ${i + 1}`, text: `Body ${tag} ${i + 1} quokka${i + 1}`,
    date: new Date(Date.UTC(2020, 0, 1 + i)),
    attachments: i % 5 === 0 ? [{ filename: `a${i}.txt`, content: `file ${i}` }] : undefined,
  })))
}

test('the whole mailbox is copied to the computer without marking anything read, and stays current', async ({ request, baseURL, user, mailbox, account }, testInfo) => {
  void account
  const base = baseURL!
  await mailbox.createFolder('Archive/Old')
  await seedMany(mailbox, 'INBOX', 25, 'Inbox')
  await seedMany(mailbox, 'Archive/Old', 10, 'Old')
  const res = await request.put(`${base}/api/accounts/${encodeURIComponent(user)}`, { headers: H, data: {} })
  expect(res.status()).toBe(200)

  const total = (await mailbox.messages('INBOX')).length + (await mailbox.messages('Archive/Old')).length
  await copied(request, base, user, total)
  expect(emlFiles(testInfo.project.name)).toHaveLength(total)
  expect((await mailbox.messages('INBOX')).every((m) => !m.flags.includes('\\Seen'))).toBe(true)
  expect((await mailbox.messages('Archive/Old')).every((m) => !m.flags.includes('\\Seen'))).toBe(true)
  const s = await status(request, base, user)
  expect(s.failed).toEqual([])
  expect(s.bytes).toBeGreaterThan(0)

  await mailbox.seed('INBOX', [{ subject: 'Later arrival', text: 'late' }])
  await mailbox.with(async (c) => {
    const lock = await c.getMailboxLock(mbox('Archive/Old'))
    try { await c.messageDelete('1:3', { uid: false }) } finally { lock.release() }
  })
  const now = (await mailbox.messages('INBOX')).length + (await mailbox.messages('Archive/Old')).length
  expect(now).toBe(total - 2)
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, now)
  expect(emlFiles(testInfo.project.name)).toHaveLength(now)
})

test('removing the account deletes its local copy', async ({ request, baseURL, user, mailbox, account }, testInfo) => {
  void account
  const base = baseURL!
  await seedMany(mailbox, 'INBOX', 3, 'Gone')
  await request.put(`${base}/api/accounts/${encodeURIComponent(user)}`, { headers: H, data: {} })
  await copied(request, base, user, (await mailbox.messages('INBOX')).length)
  expect(emlFiles(testInfo.project.name).length).toBeGreaterThan(0)
  const del = await request.delete(`${base}/api/accounts/${encodeURIComponent(user)}`, { headers: H })
  expect(del.status()).toBe(200)
  expect(emlFiles(testInfo.project.name)).toHaveLength(0)
})

test('a folder renamed elsewhere does not leave a second copy', async ({ app, request, baseURL, user, mailbox }, testInfo) => {
  await mailbox.createFolder('Before')
  await seedMany(mailbox, 'Before', 1, 'Move')
  const sync = () => request.post(`${baseURL}/api/offline/sync`, { headers: H, data: { email: user } })
  await sync()
  await copied(request, baseURL!, user, 1)
  await mailbox.with(async c => { await c.mailboxRename(mbox('Before'), mbox('After')) })
  await sync()
  await expect.poll(async () => (await status(request, baseURL!, user)).usage.folders.map(f => f.path)).toContain(mbox('After'))
  await copied(request, baseURL!, user, 1)
  await app.reload()
  await expect(folderButton(app, 'Before')).toHaveCount(0)
  await folderButton(app, 'After').click()
  await expect(app.locator('.message-row .message-subject')).toHaveText('Move 1')
  expect(await mailbox.messages('After')).toHaveLength(1)
  expect(emlFiles(testInfo.project.name)).toHaveLength(1)
})
