import { test, expect } from './fixtures'
import { Dav } from './dav'

test('a contact keeps several addresses and numbers, a birthday and a photo on the server', async ({ app, user }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  const card = async () => Object.values(await dav.list(book))[0].replace(/\r?\n[ \t]/g, '')
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await app.getByRole('button', { name: '+ New contact' }).click()
  const dialog = app.getByRole('dialog', { name: 'New contact' })
  await dialog.getByLabel('Name').fill('Erika Muster')
  await dialog.getByLabel('Email').fill('erika@example.test')
  await dialog.getByRole('button', { name: 'Add email' }).click()
  await dialog.getByLabel('Email 2').fill('work@example.test')
  await dialog.getByLabel('Phone').fill('111')
  await dialog.getByRole('button', { name: 'Add phone' }).click()
  await dialog.getByLabel('Phone 2').fill('222')
  await dialog.getByLabel('Birthday').fill('2001-05-06')
  const drawn = await app.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 400
    canvas.getContext('2d')!.fillRect(0, 0, 200, 400)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await dialog.getByLabel('Photo').setInputFiles({ name: 'face.png', mimeType: 'image/png', buffer: Buffer.from(drawn, 'base64') })
  await expect(dialog.getByRole('img', { name: 'Contact' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(app.locator('.contacts img.av')).toBeVisible()
  const made = await card()
  for (const text of ['erika@example.test', 'work@example.test', 'TYPE=CELL:222', 'BDAY:2001-05-06', 'PHOTO;ENCODING=']) expect(made).toContain(text)

  await app.getByRole('button', { name: 'Edit contact Erika Muster' }).click()
  const edit = app.getByRole('dialog', { name: 'Edit contact' })
  await expect(edit.getByLabel('Birthday')).toHaveValue('2001-05-06')
  await edit.getByRole('button', { name: 'Remove address 1' }).click()
  await edit.getByRole('button', { name: 'Remove photo' }).click()
  await edit.getByRole('button', { name: 'Save changes' }).click()
  await expect(app.locator('.contacts img.av')).toHaveCount(0)
  await expect.poll(card).not.toContain('erika@example.test')
  expect(await card()).toContain('work@example.test')
  expect(await card()).toContain('222')
})
