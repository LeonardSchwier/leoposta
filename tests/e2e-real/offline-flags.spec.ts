import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, expect, TOKEN, mbox, type Mailbox } from './fixtures'
import { dataDir } from './stateDir'
import { copied } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }

function readCopy(project: string) {
  const root = path.join(dataDir(project), 'offline')
  const acct = fs.readdirSync(root)[0]
  const db = new DatabaseSync(path.join(root, acct, 'store.sqlite'), { readOnly: true })
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    const flags = Object.fromEntries((db.prepare('SELECT subject, flags FROM messages WHERE folder = ?').all('INBOX') as { subject: string; flags: string }[])
      .map((r) => [r.subject, (JSON.parse(r.flags) as string[]).sort()]))
    const modseq = (db.prepare('SELECT highestmodseq FROM folders WHERE path = ?').get('INBOX') as { highestmodseq: string | null }).highestmodseq
    return { flags, modseq }
  } finally { db.close() }
}

async function change(mailbox: Mailbox, uids: string, add: string[], remove: string[]) {
  await mailbox.with(async (c) => {
    const lock = await c.getMailboxLock(mbox('INBOX'))
    try {
      if (add.length) await c.messageFlagsAdd(uids, add, { uid: true })
      if (remove.length) await c.messageFlagsRemove(uids, remove, { uid: true })
    } finally { lock.release() }
  })
}

test('flags another client set or removed reach the copy through the changed-since pass, and the server position is remembered', async ({ request, baseURL, user, mailbox, account }, testInfo) => {
  void account
  const base = baseURL!
  await mailbox.seed('INBOX', Array.from({ length: 6 }, (_, i) => ({ subject: `Flags ${i + 1}`, text: `body ${i + 1}`, flags: i === 5 ? ['\\Seen'] : [] })))
  const res = await request.put(`${base}/api/accounts/${encodeURIComponent(user)}`, { headers: H, data: {} })
  expect(res.status()).toBe(200)
  await copied(request, base, user, 6)

  const first = readCopy(testInfo.project.name)
  expect(first.modseq, 'the server reports a mod-sequence, so the changed-since pass is used').not.toBeNull()
  expect(first.flags['Flags 6']).toEqual(['\\Seen'])

  const all = await mailbox.messages('INBOX')
  const uid = (subject: string) => String(all.find((m) => m.subject === subject)!.uid)
  await change(mailbox, uid('Flags 2'), ['\\Flagged'], [])
  await change(mailbox, uid('Flags 3'), ['\\Seen'], [])
  await change(mailbox, uid('Flags 6'), [], ['\\Seen'])
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })

  await expect.poll(() => readCopy(testInfo.project.name).flags, { timeout: 30_000 }).toMatchObject({
    'Flags 1': [], 'Flags 2': ['\\Flagged'], 'Flags 3': ['\\Seen'], 'Flags 4': [], 'Flags 5': [], 'Flags 6': [],
  })
  await expect.poll(() => Number(readCopy(testInfo.project.name).modseq), { timeout: 10_000 }).toBeGreaterThan(Number(first.modseq))
})
