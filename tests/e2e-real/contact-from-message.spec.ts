import { execFileSync } from 'node:child_process'
import { offlineStatus } from './helpers-offline'
import { test, expect, TOKEN } from './fixtures'
import { Dav } from './dav'
import { moreMenu, openRow } from './helpers-actions'

test('the sender and a recipient of an open message are added to the contacts', async ({ app, user, mailbox }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  await mailbox.seed('INBOX', [{ subject: 'Meet Erika', text: 'Hello', from: 'Erika Muster <erika@example.test>', cc: ['ben@example.test'] }])
  await mailbox.with(async (client) => {
    await client.append('INBOX', 'From: Group Sender <sender@example.test>\r\nTo: Friends: ben@example.test;\r\nSubject: Group mail\r\n\r\nHello')
  })
  await app.reload()
  await openRow(app, 'Meet Erika')
  const dialog = app.getByRole('dialog', { name: 'Add to Contacts' })
  const stored = async () => Object.values(await dav.list(book)).join('')

  await moreMenu(app, /^Add to Contacts/)
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('Erika Muster')
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(dialog.getByRole('status')).toHaveText('Added Erika Muster to People.')
  expect(await stored()).toContain('FN:Erika Muster')
  expect(await stored()).toContain('erika@example.test')
  await dialog.getByRole('button', { name: 'Done' }).click()

  await moreMenu(app, /^Add to Contacts/)
  await expect(dialog).toContainText('Already in People.')
  await expect(dialog.getByRole('button', { name: 'Add Anyway' })).toBeVisible()
  await dialog.getByRole('combobox', { name: 'Person' }).selectOption('ben@example.test')
  await expect(dialog.getByRole('button', { name: 'Add', exact: true })).toBeEnabled()
  await expect(dialog).not.toContainText('Already in')
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Ben Example')
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(dialog.getByRole('status')).toHaveText('Added Ben Example to People.')
  expect(await stored()).toContain('FN:Ben Example')
  await expect(dialog.getByRole('button', { name: 'Done' })).toBeFocused()
  await app.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  await openRow(app, 'Group mail')
  await moreMenu(app, /^Add to Contacts/)
  await expect(dialog.getByRole('combobox', { name: 'Person' }).locator('option')).toHaveCount(2)
  await dialog.getByRole('combobox', { name: 'Person' }).selectOption('sender@example.test')
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText('Group Sender')
  expect(await stored()).toContain('sender@example.test')
  await app.keyboard.press('Escape')
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await expect(app.locator('.row .nm', { hasText: 'Ben Example' })).toBeVisible()
  await expect(app.locator('.row .nm', { hasText: 'Erika Muster' })).toBeVisible()
})

test('a server without an address book is named as the reason', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'No book', text: 'Hello' }])
  await app.reload()
  await openRow(app, 'No book')
  await moreMenu(app, /^Add to Contacts/)
  const dialog = app.getByRole('dialog', { name: 'Add to Contacts' })
  await expect(dialog).toContainText('The CardDAV server has no address book for this account.')
  await expect(dialog.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0)
})

test('an offline sender is queued and delivered exactly once after reconnecting', async ({ app, user, mailbox, request, baseURL }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  await mailbox.seed('INBOX', [{ subject: 'Offline sender', text: 'Hello', from: 'Erika Muster <erika@example.test>' }])
  const sync = () => request.post(baseURL + '/api/offline/sync', { headers: { 'x-leoposta-token': TOKEN }, data: { email: user } })
  const status = () => offlineStatus(request, baseURL!, user)
  await sync()
  await expect.poll(async () => (await status()).dav, { timeout: 30000 }).toMatchObject({ state: 'idle', books: 1 })
  await app.reload()
  await openRow(app, 'Offline sender')
  const command = (action: string) => execFileSync('bash', ['tests/stack/stack.sh', action], { stdio: 'pipe' })
  command('stop-dav')
  try {
    await moreMenu(app, /^Add to Contacts/)
    const dialog = app.getByRole('dialog', { name: 'Add to Contacts' })
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog.getByRole('status')).toContainText('Saved on this computer')
    expect((await status()).changes.pending).toBe(1)
  } finally {
    command('start-dav')
  }
  await sync()
  await expect.poll(async () => (await status()).changes, { timeout: 30000 }).toMatchObject({ pending: 0, failed: 0 })
  const cards = Object.values(await dav.list(book))
  expect(cards).toHaveLength(1)
  expect(cards[0]).toContain('erika@example.test')
})
