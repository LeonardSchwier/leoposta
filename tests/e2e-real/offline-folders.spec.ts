import { execFileSync } from 'node:child_process'
import { test, expect, TOKEN, mbox } from './fixtures'
import { expectList, folderButton, folderPaths, rightClick, withPrompt, revealFolder } from './helpers-folders'
import { copied, offlineStatus } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }
const SAVED = 'Saved on this computer. It will reach the server when it can be reached.'
const imap = (cmd: 'stop-imap' | 'start-imap') => execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' })

test.use({ allowApiErrors: [/api\/idle/] })

test('folders created, renamed and deleted with the mail server stopped appear in the app at once and reach the server in order when it is back', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(150_000)
  const base = baseURL!
  await mailbox.createFolder('Old')
  await mailbox.createFolder('Doomed')
  await mailbox.seed('Old', [{ subject: 'Old mail', text: 'Old text' }])
  await mailbox.seed('Doomed', [{ subject: 'Doomed mail', text: 'Doomed text' }])
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 2)
  await app.reload()
  await expect(folderButton(app, 'Old')).toBeVisible()

  imap('stop-imap')
  let back = false
  try {
    await app.reload()
    await expect(folderButton(app, 'Old')).toBeVisible()

    await withPrompt(app, 'Fresh', async () => {
      await app.locator('.sidebar button[aria-label="New folder"]').click()
    }, /folder name/i)
    await expect(app.getByText(SAVED).last()).toBeVisible()
    await expect(folderButton(app, 'Fresh')).toBeVisible()

    await rightClick(folderButton(app, 'Old'))
    await withPrompt(app, 'Renamed', async () => {
      await app.locator('.context-menu').getByText('Rename').click()
    })
    await expect(folderButton(app, 'Renamed')).toBeVisible()
    await expect(folderButton(app, 'Old')).toHaveCount(0)
    await folderButton(app, 'Renamed').click()
    await expectList(app, ['Old mail'])

    await rightClick(folderButton(app, 'Doomed'))
    await withPrompt(app, '', async () => {
      await app.locator('.context-menu').getByText('Delete Folder').click()
    })
    await expect(folderButton(app, 'Doomed')).toHaveCount(0)

    expect((await offlineStatus(request, base, user)).changes.pending).toBe(3)
  } finally {
    imap('start-imap')
    back = true
  }
  expect(back).toBe(true)

  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await expect.poll(async () => (await offlineStatus(request, base, user)).changes, { timeout: 30_000 }).toMatchObject({ pending: 0, failed: 0 })
  const paths = await folderPaths(mailbox)
  expect(paths).toContain(mbox('Fresh'))
  expect(paths).toContain(mbox('Renamed'))
  expect(paths).not.toContain(mbox('Old'))
  expect(paths).not.toContain(mbox('Doomed'))
  expect((await mailbox.messages('Renamed')).map((m) => m.subject)).toEqual(['Old mail'])

  await app.reload()
  await revealFolder(app, 'Renamed')
  await expect(folderButton(app, 'Fresh')).toBeVisible()
  await expect(folderButton(app, 'Old')).toHaveCount(0)
})

test('after a folder is renamed and its old name is used again, the renamed folder still shows its own mail text offline', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(150_000)
  const base = baseURL!
  await mailbox.createFolder('Old')
  await mailbox.seed('Old', [{ subject: 'First mail', text: 'First text' }])
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 1)
  await app.reload()
  await rightClick(folderButton(app, 'Old'))
  await withPrompt(app, 'Renamed', async () => {
    await app.locator('.context-menu').getByText('Rename').click()
  })
  await expect(folderButton(app, 'Renamed')).toBeVisible()

  await mailbox.createFolder('Old')
  await mailbox.seed('Old', [{ subject: 'Second mail', text: 'Second text' }])
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 2)

  imap('stop-imap')
  try {
    await app.reload()
    await folderButton(app, 'Renamed').click()
    await expectList(app, ['First mail'])
    await app.locator('.message-row', { hasText: 'First mail' }).click()
    await expect(app.locator('.message-content')).toContainText('First text')
  } finally {
    imap('start-imap')
  }
})
