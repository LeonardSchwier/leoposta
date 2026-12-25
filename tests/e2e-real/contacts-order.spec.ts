import { test, expect } from './fixtures'
import { Dav } from './dav'
import { openPreferences } from './helpers-actions'

test('the address book called Contacts is on top and selected first; a default address book from Preferences wins for new contacts and the first view', async ({ app, user }) => {
  const dav = new Dav(user)
  await dav.mkaddressbook('zeta', 'Zeta')
  await dav.mkaddressbook('contacts', 'Contacts')
  await dav.mkaddressbook('alpha', 'Alpha')
  await dav.put(`${dav.base}contacts/c1.vcf`, 'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:c1\r\nFN:Main Person\r\nEMAIL:main@example.test\r\nEND:VCARD\r\n', 'text/vcard')
  await dav.put(`${dav.base}alpha/a1.vcf`, 'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:a1\r\nFN:Alpha Person\r\nEMAIL:alpha@example.test\r\nEND:VCARD\r\n', 'text/vcard')
  await app.reload()

  const expectContactsOnTop = async () => {
    await expect(app.locator('.c-item .c-name').first()).toHaveText('Contacts')
    await expect(app.locator('.c-item .c-name')).toHaveCount(3)
    await expect.poll(async () => (await app.locator('.c-item .c-name').allTextContents()).slice(1).sort()).toEqual(['Alpha', 'Zeta'])
  }
  const open = async () => {
    await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).first().click()
    await expect(app.getByRole('heading', { name: 'Address Books' })).toBeVisible()
  }
  await open()
  await expectContactsOnTop()
  await expect(app.locator('.c-item.active .c-name')).toHaveText('Contacts')
  await expect(app.getByText('Main Person')).toBeVisible()
  await app.getByRole('button', { name: '+ New contact' }).click()
  await expect(app.getByLabel('Create in').locator('option').first()).toHaveText('Contacts')
  await expect(app.getByLabel('Create in').locator('option:checked')).toHaveText('Contacts')
  await app.getByRole('dialog', { name: 'New contact' }).getByRole('button', { name: 'Cancel' }).click()

  await openPreferences(app, 'Accounts')
  await app.getByRole('button', { name: `Edit ${user}` }).click()
  const select = app.getByLabel('Default address book')
  await expect(select.locator('option')).toHaveCount(4)
  const options = await select.locator('option').allTextContents()
  expect(options.slice(0, 2)).toEqual(['First in the list', 'Contacts'])
  expect(options.slice(2).sort()).toEqual(['Alpha', 'Zeta'])
  const saved = app.waitForResponse((r) => r.url().endsWith('/api/defaults') && r.request().method() === 'PUT' && r.ok())
  await select.selectOption({ label: 'Alpha' })
  await saved
  await app.getByRole('button', { name: 'Close preferences' }).click()

  await app.reload()
  await open()
  await expectContactsOnTop()
  await expect(app.locator('.c-item.active .c-name')).toHaveText('Alpha')
  await expect(app.getByText('Alpha Person')).toBeVisible()
  await app.getByRole('button', { name: '+ New contact' }).click()
  await expect(app.getByLabel('Create in').locator('option:checked')).toHaveText('Alpha')
})
