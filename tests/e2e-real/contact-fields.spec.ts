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

test('removing a grouped address preserves shared phone and special date labels on the server', async ({ app, user }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  const item = book + 'shared.vcf'
  await dav.put(item, [
    'BEGIN:VCARD', 'VERSION:4.0', 'UID:shared', 'FN:Erika Shared',
    'item1.EMAIL:old@example.test', 'item1.TEL;VALUE=uri:tel:+49123;ext=42',
    'item1.X-ABLabel:Shared', 'item1.X-ABDATE:2001-02-03',
    'EMAIL:other@example.test', 'END:VCARD', ''
  ].join('\r\n'), 'text/vcard')
  const card = async () => (await dav.list(book))[item].replace(/\r?\n[ \t]/g, '')
  const before = await card()
  const storedPhone = before.split(/\r?\n/).find(line => /^item1\.TEL[;:]/i.test(line))
  expect(storedPhone).toMatch(/:tel:\+49123\\?;ext=42$/i)
  expect(before).toMatch(/item1\.X-ABLabel:Shared/i)
  expect(before).toMatch(/item1\.X-ABDATE:2001-02-03/i)
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await app.getByRole('button', { name: 'Edit contact Erika Shared' }).click()
  const edit = app.getByRole('dialog', { name: 'Edit contact' })
  await expect(edit.getByLabel('Phone')).toHaveValue('+49123;ext=42')
  await edit.getByLabel('Phone').fill('+49456;ext=42')
  await edit.getByRole('button', { name: 'Remove address 1' }).click()
  await edit.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(card).not.toContain('old@example.test')
  const after = await card()
  expect(after).toContain('other@example.test')
  expect(after.split(/\r?\n/)).toContain(storedPhone!.replace('+49123', '+49456'))
  expect(after).toMatch(/item1\.X-ABLabel:Shared/i)
  expect(after).toMatch(/item1\.X-ABDATE:2001-02-03/i)
  await app.reload()
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await app.getByRole('button', { name: 'Edit contact Erika Shared' }).click()
  await expect(edit.getByLabel('Phone')).toHaveValue('+49456;ext=42')
})

test('a photo on a version 4 card survives saving and a later edit', async ({ app, user }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  await dav.put(`${book}four.vcf`, ['BEGIN:VCARD', 'VERSION:4.0', 'UID:four', 'FN:Erika Four', 'EMAIL:four@example.test', 'END:VCARD', ''].join('\r\n'), 'text/vcard')
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await app.getByRole('button', { name: 'Edit contact Erika Four' }).click()
  const edit = app.getByRole('dialog', { name: 'Edit contact' })
  const drawn = await app.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 100
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await edit.getByLabel('Photo').setInputFiles({ name: 'face.png', mimeType: 'image/png', buffer: Buffer.from(drawn, 'base64') })
  await expect(edit.getByRole('img', { name: 'Contact' })).toBeVisible()
  await edit.getByRole('button', { name: 'Save changes' }).click()
  const shown = app.locator('.contacts img.av')
  await expect.poll(() => shown.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  await app.getByRole('button', { name: 'Edit contact Erika Four' }).click()
  await edit.getByLabel('Organization').fill('Alpha')
  await edit.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(async () => Object.values(await dav.list(book))[0]).toContain('ORG:Alpha')
  await app.reload()
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await expect.poll(() => shown.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
})

test('cancelling a slow photo does not attach it to the next card', async ({ app, user }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  const create = app.getByRole('button', { name: '+ New contact' })
  await create.click()
  const dialog = app.getByRole('dialog', { name: 'New contact' })
  const png = await app.evaluate(() => {
    const decode = window.createImageBitmap
    window.createImageBitmap = async (...args: unknown[]) => {
      await new Promise<void>((resolve) => window.addEventListener('decode-photo', () => resolve(), { once: true }))
      return Reflect.apply(decode, window, args)
    }
    return document.createElement('canvas').toDataURL().split(',')[1]
  })
  await dialog.getByLabel('Photo').setInputFiles({ name: 'face.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await create.click()
  await dialog.getByLabel('Name').fill('Next Contact')
  await expect(dialog.getByRole('button', { name: 'Create' })).toBeEnabled()
  await app.evaluate(() => window.dispatchEvent(new Event('decode-photo')))
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect.poll(async () => Object.values(await dav.list(book)).length).toBe(1)
  expect(Object.values(await dav.list(book))[0]).not.toContain('PHOTO')
})
