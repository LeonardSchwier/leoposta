import fs from 'node:fs'
import path from 'node:path'
import { dataDir } from './stateDir'
import { test, expect, TOKEN } from './fixtures'
import { copied, offlineStatus } from './helpers-offline'
import { openPreferences } from './helpers-actions'

const H = { 'x-leoposta-token': TOKEN }

test.use({ allowApiErrors: [/api\/idle/] })

test('a failed preferences write leaves the same offline pause and time window after reload', async ({ app, request, baseURL, user }, info) => {
  const post = (name: string, value: Record<string, unknown>) => request.post(`${baseURL}/api/offline/${name}`, {
    headers: H, data: { email: user, ...value },
  })
  expect((await post('pause', { paused: true })).status()).toBe(200)
  expect((await post('scope', { scope: '3m', skip: [] })).status()).toBe(200)
  for (const [file, name, value] of [
    ['paused.json', 'pause', { paused: false }],
    ['scope.json', 'scope', { scope: 'all', skip: [] }],
  ] as const) {
    const target = path.join(dataDir(info.project.name), 'offline', file)
    const backup = target + '.held'
    expect(fs.existsSync(backup)).toBe(false)
    fs.renameSync(target, backup)
    try {
      fs.mkdirSync(target)
      try {
        const failed = await post(name, value)
        expect(failed.status()).toBe(500)
        expect(await failed.json()).toEqual({ error: 'internal_error' })
      } finally {
        fs.rmdirSync(target)
      }
    } finally {
      fs.renameSync(backup, target)
    }
  }
  expect(await offlineStatus(request, baseURL!, user)).toMatchObject({ paused: 'user', scope: { scope: '3m', skip: [] } })
  await app.reload()
  await openPreferences(app, 'Offline')
  await expect(app.getByRole('button', { name: 'Resume' })).toBeVisible()
  await expect(app.getByTestId('offline-scope').getByRole('combobox')).toHaveValue('3m')
})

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
