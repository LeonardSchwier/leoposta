import { execFileSync } from 'node:child_process'
import { offlineStatus } from './helpers-offline'
import { test, expect, TOKEN } from './fixtures'
import { Dav } from './dav'

const card = (uid: string, lines: string[]) => ['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}`, ...lines, 'END:VCARD', ''].join('\r\n')

test('duplicates are previewed and merged on the server; a name alone is not ticked', async ({ app, user }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  const put = (uid: string, lines: string[]) => dav.put(`${book}${uid}.vcf`, card(uid, lines), 'text/vcard')
  await put('one', ['FN:Erika Muster', 'N:Muster;Erika;;;', 'EMAIL:erika@example.test', 'TEL;TYPE=HOME:111', 'ORG:Alpha', 'NOTE:from one'])
  await put('two', ['FN:Erika M.', 'N:M.;Erika;;;', 'EMAIL:erika@example.test', 'EMAIL:work@example.test', 'TEL;TYPE=WORK:111', 'ORG:Beta'])
  await put('three', ['FN:Max Beispiel', 'N:Beispiel;Max;;;', 'EMAIL:max@example.test'])
  await put('four', ['FN:Max Beispiel', 'N:Beispiel;Max;;;', 'EMAIL:other.max@example.test'])
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await expect(app.locator('.contacts .row')).toHaveCount(4)
  await app.getByRole('button', { name: 'Find duplicates' }).click()
  const dialog = app.getByRole('dialog', { name: 'Duplicate Contacts' })
  await expect(dialog.getByRole('checkbox')).toHaveCount(2)
  await expect(dialog.getByRole('checkbox', { name: 'Merge 2 cards', exact: true })).toBeChecked()
  await expect(dialog.getByRole('checkbox', { name: 'Merge 2 cards with the same name' })).not.toBeChecked()
  const first = dialog.locator('fieldset').filter({ hasText: 'Alpha' })
  await expect(first.locator('li').filter({ hasText: 'Alpha' })).toContainText('from one')
  await expect(first.locator('li').filter({ hasText: 'Beta' })).toContainText('work@example.test')
  await expect(first.locator('.result')).toContainText(/Organization: (Alpha|Beta)/)
  await expect(first.locator('.result')).toContainText('Alpha')
  await expect(first.locator('.result')).toContainText('Beta')
  await dialog.getByRole('button', { name: 'Merge ticked' }).click()
  await expect(dialog.getByRole('status')).toHaveText('Merged. 1 duplicate card deleted.')
  await dialog.getByRole('button', { name: 'Close' }).last().click()
  await expect(app.locator('.contacts .row')).toHaveCount(3)
  const cards = Object.values(await dav.list(book)).map((c) => c.replace(/\r?\n[ \t]/g, ''))
  expect(cards).toHaveLength(3)
  const merged = cards.find((c) => c.includes('work@example.test'))!
  for (const text of ['EMAIL:erika@example.test', 'TYPE=HOME:111', 'TYPE=WORK:111', 'from one']) expect(merged).toContain(text)
})

test('a card changed after the preview stops the merge and nothing is deleted', async ({ app, user }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  const put = (uid: string, lines: string[]) => dav.put(`${book}${uid}.vcf`, card(uid, lines), 'text/vcard')
  await put('one', ['FN:Erika Muster', 'EMAIL:erika@example.test'])
  await put('two', ['FN:Erika Muster', 'EMAIL:erika@example.test'])
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await app.getByRole('button', { name: 'Find duplicates' }).click()
  const dialog = app.getByRole('dialog', { name: 'Duplicate Contacts' })
  await expect(dialog.getByRole('checkbox')).toBeChecked()
  await put('two', ['FN:Erika Muster', 'EMAIL:erika@example.test', 'TEL:999'])
  await dialog.getByRole('button', { name: 'Merge ticked' }).click()
  await expect(dialog.getByRole('alert')).toContainText('changed meanwhile')
  expect(Object.values(await dav.list(book))).toHaveLength(2)
})

test('a group that starts referencing a duplicate after preview blocks deletion', async ({ app, user }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  for (const uid of ['one', 'two']) {
    await dav.put(book + uid + '.vcf', card(uid, ['FN:Erika Muster', 'EMAIL:erika@example.test']), 'text/vcard')
  }
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await app.getByRole('button', { name: 'Find duplicates' }).click()
  const dialog = app.getByRole('dialog', { name: 'Duplicate Contacts' })
  await expect(dialog.getByRole('checkbox')).toBeChecked()
  await dav.put(book + 'group.vcf', card('group', ['FN:Friends', 'X-ADDRESSBOOKSERVER-KIND:group', 'X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:one', 'X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:two']), 'text/vcard')
  await dialog.getByRole('button', { name: 'Merge ticked' }).click()
  await expect(dialog.getByRole('alert')).toContainText('distribution list')
  expect(Object.values(await dav.list(book))).toHaveLength(3)
})

test('a queued duplicate deletion is pending until the server can confirm it', async ({ app, user, request, baseURL }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  for (const uid of ['one', 'two']) {
    await dav.put(book + uid + '.vcf', card(uid, ['FN:Erika Muster', 'EMAIL:erika@example.test', 'NOTE:' + uid]), 'text/vcard')
  }
  const sync = () => request.post(baseURL + '/api/offline/sync', { headers: { 'x-leoposta-token': TOKEN }, data: { email: user } })
  const status = () => offlineStatus(request, baseURL!, user)
  await sync()
  await expect.poll(async () => (await status()).dav, { timeout: 30000 }).toMatchObject({ state: 'idle', contacts: 2 })
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await app.getByRole('button', { name: 'Find duplicates' }).click()
  const dialog = app.getByRole('dialog', { name: 'Duplicate Contacts' })
  await expect(dialog.getByRole('checkbox')).toBeChecked()
  const command = (action: string) => execFileSync('bash', ['tests/stack/stack.sh', action], { stdio: 'pipe' })
  let stopped = false
  await app.route('**/api/contact?*', async (route) => {
    if (route.request().method() === 'DELETE') {
      command('stop-dav')
      stopped = true
    }
    await route.continue()
  })
  try {
    await dialog.getByRole('button', { name: 'Merge ticked' }).click()
    await expect(dialog.getByRole('status')).toContainText('1 deletion pending')
    expect((await status()).changes.pending).toBe(1)
  } finally {
    if (stopped) command('start-dav')
  }
  expect(Object.values(await dav.list(book))).toHaveLength(2)
  await sync()
  await expect.poll(async () => (await status()).changes, { timeout: 30000 }).toMatchObject({ pending: 0, failed: 0 })
  expect(Object.values(await dav.list(book))).toHaveLength(1)
})
