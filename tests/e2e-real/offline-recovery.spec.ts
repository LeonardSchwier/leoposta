import fs from 'node:fs'
import path from 'node:path'
import { test, expect, TOKEN } from './fixtures'
import { dataDir } from './stateDir'
import { copied, offlineStatus } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }

test('a damaged offline database is moved aside and the copy is rebuilt from the server; the app keeps working', async ({ app, request, baseURL, user, mailbox }, testInfo) => {
  const base = baseURL!
  await mailbox.seed('INBOX', ['Alpha', 'Bravo', 'Charlie'].map((subject, i) => ({ subject, text: `${subject} text`, date: new Date(Date.UTC(2024, 0, 3 - i, 10)) })))
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 3)

  const root = path.join(dataDir(testInfo.project.name), 'offline')
  const accountDir = path.join(root, fs.readdirSync(root)[0])
  const file = path.join(accountDir, 'store.sqlite')
  const bytes = fs.readFileSync(file)
  fs.writeFileSync(file, Buffer.concat([bytes.subarray(0, 4096), Buffer.alloc(8192, 0xff), bytes.subarray(12288)]))

  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 3)

  expect(fs.readdirSync(accountDir).filter((f) => /^store\.sqlite\.corrupt-[^.]*$/.test(f))).toHaveLength(1)
  expect(fs.statSync(file).mode & 0o077).toBe(0)
  expect((await offlineStatus(request, base, user)).error).toBe('')
  await app.reload()
  await expect(app.locator('.message-row', { hasText: 'Alpha' })).toBeVisible()
})
