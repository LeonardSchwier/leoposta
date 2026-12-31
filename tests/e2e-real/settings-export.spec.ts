import fs from 'node:fs'
import { test, expect, TOKEN, PASSWORD } from './fixtures'
import { openPreferences } from './helpers-actions'

const rule = { id: 'r1', enabled: true, conditions: [{ field: 'subject', operator: 'contains', value: 'Invoice' }], action: { type: 'flag' } }

test('settings are exported without secrets and imported again', async ({ app, user, request, baseURL }) => {
  const headers = { 'x-leoposta-token': TOKEN, 'x-account': user }
  const api = async (method: 'get' | 'put', path: string, data?: unknown) => {
    const res = await request[method](`${baseURL}/api${path}`, { headers, data })
    expect(res.status(), path).toBe(200)
    return res.json()
  }
  await api('put', '/preferences', { undoSendSeconds: 10, linkProtection: false })
  await api('put', '/rules', { rules: [rule] })
  await api('put', `/accounts/${encodeURIComponent(user)}`, { signature: { enabled: true, text: 'Kind regards, Erika', position: 'standard' } })

  await api('put', '/new-mail/settings', { enabled: false, folders: { [user]: ['INBOX', 'Sent'] } })

  await openPreferences(app, 'General')
  const panel = app.getByTestId('settings-transfer')
  const waiting = app.waitForEvent('download')
  await panel.getByRole('button', { name: 'Export Settings…' }).click()
  const download = await waiting
  expect(download.suggestedFilename()).toBe('leoposta-settings.json')
  const text = fs.readFileSync(await download.path(), 'utf8')
  expect(text).not.toContain(`"${PASSWORD}"`)
  expect(text).not.toMatch(/Pass"/)
  const file = JSON.parse(text)
  expect(file.preferences).toMatchObject({ undoSendSeconds: 10, linkProtection: false })

  await api('put', '/preferences', { undoSendSeconds: 60, linkProtection: true })
  await api('put', '/rules', { rules: [] })
  await api('put', `/accounts/${encodeURIComponent(user)}`, { aliases: [{ email: 'alias@example.test', name: 'Alias' }], catchAll: 'example.test', signature: { enabled: false, text: '', position: 'standard' } })

  file.notifications.folders = { [user.toUpperCase()]: ['INBOX'] }
  await api('put', '/new-mail/settings', { enabled: true, folders: { [user]: ['Sent'] } })
  file.accounts.push({ ...file.accounts[0], email: 'ben@example.test', name: 'Ben', imapHost: 'imap.example.test', imapUser: 'ben', smtpUser: 'ben-out' })
  const pick = async (content: string) => panel.getByLabel('Import Settings').setInputFiles({ name: 'settings.json', mimeType: 'application/json', buffer: Buffer.from(content) })

  await pick('not a settings file')
  await expect(panel.getByRole('alert')).toHaveText('This is not a Leoposta settings file.')

  await pick(JSON.stringify({ ...file, accounts: [{ email: user, aliases: [{ name: 'Work' }] }] }))
  await expect(panel.getByRole('alert')).toContainText('sender addresses')
  expect((await api('get', '/accounts'))[0].aliases).toHaveLength(1)

  await pick(JSON.stringify(file))
  const dialog = app.getByRole('dialog', { name: 'Import Settings' })
  await expect(dialog).toContainText('Mail rules (1, replaces your 0)')
  await expect(dialog).toContainText('When subject contains "Invoice" → flag')
  await expect(dialog).toContainText('Ask before opening links: on → off')
  await expect(dialog).toContainText('Switches off a protection')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  expect((await api('get', '/preferences')).undoSendSeconds).toBe(60)
  await pick(JSON.stringify(file))
  expect((await api('get', '/preferences')).undoSendSeconds).toBe(60)
  await dialog.getByRole('button', { name: 'Import', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText('settings imported')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Done' })).toBeFocused()

  expect(await api('get', '/preferences')).toMatchObject({ undoSendSeconds: 10, linkProtection: false })
  expect((await api('get', '/rules')).rules.map((r: { id: string }) => r.id)).toEqual(['r1'])
  const accounts = await api('get', '/accounts')
  expect(accounts.find((a: { email: string }) => a.email === user).signature.text).toBe('Kind regards, Erika')
  expect(accounts).toHaveLength(1)
  expect(accounts[0].aliases).toEqual([])
  expect(accounts[0].catchAll ?? '').toBe('')
  expect((await api('get', '/new-mail/settings')).folders[user]).toEqual(['INBOX'])

  await dialog.getByRole('button', { name: 'Set up ben@example.test' }).click()
  await expect(app.locator('#acct-email')).toHaveValue('ben@example.test')
  await expect(app.locator('#imap-host')).toHaveValue('imap.example.test')
  await expect(app.locator('#acct-login')).toHaveValue('ben')
  await expect(app.locator('#acct-smtp-login')).toHaveValue('ben-out')
  await expect(app.locator('#acct-pass')).toHaveValue('')
  await expect(app.getByText('Your password goes to imap.example.test')).toBeVisible()
  await app.locator('#acct-email').fill('other@different.test')
  await expect(app.getByText(/Your password goes to imap.example.test/)).toBeVisible()
  await expect(app.getByRole('alert').filter({ hasText: 'Outside your mail domain' })).toContainText('imap.example.test')
})

test('duplicate accounts keep the first name and colour after confirmation', async ({ app, user, request, baseURL }) => {
  const accounts = async () => {
    const response = await request.get(`${baseURL}/api/accounts`, { headers: { 'x-leoposta-token': TOKEN, 'x-account': user } })
    expect(response.status()).toBe(200)
    return response.json()
  }
  const before = await accounts()
  const file = {
    format: 'leoposta-settings', version: 1,
    accounts: [
      { email: user, name: 'First', color: 'teal' },
      { email: user.toUpperCase(), name: 'Second', color: 'red' },
    ],
  }
  await openPreferences(app, 'General')
  await app.getByTestId('settings-transfer').getByLabel('Import Settings').setInputFiles({
    name: 'settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)),
  })
  const dialog = app.getByRole('dialog', { name: 'Import Settings' })
  await expect(dialog.getByRole('checkbox')).toHaveCount(1)
  expect(await accounts()).toEqual(before)
  await dialog.getByRole('button', { name: 'Import', exact: true }).click()
  await expect(dialog.getByRole('status')).toHaveText('1 settings imported.')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  expect(await accounts()).toMatchObject([{ email: user, name: 'First', color: 'teal' }])
})

test.describe('partial import', () => {
  test.use({ allowApiErrors: [['/api/preferences -> 400', /status of 400/], { scope: 'test' }] })

test('a value the server refuses is named and the rest is still imported', async ({ app, request, baseURL }) => {
  const file = { format: 'leoposta-settings', version: 1, preferences: { dateLocale: 'xx-XX', undoSendSeconds: 5 } }
  await openPreferences(app, 'General')
  await app.getByTestId('settings-transfer').getByLabel('Import Settings').setInputFiles({ name: 'settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) })
  const dialog = app.getByRole('dialog', { name: 'Import Settings' })
  await dialog.getByRole('button', { name: 'Import', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('Date format: Invalid value for dateLocale')
  await expect(dialog.getByRole('status')).toHaveText('1 settings imported.')
  const saved = await (await request.get(`${baseURL}/api/preferences`, { headers: { 'x-leoposta-token': TOKEN } })).json()
  expect(saved).toMatchObject({ undoSendSeconds: 5, dateLocale: 'auto' })
})
})
