import { test, expect } from './fixtures'
import { Dav } from './dav'

const card = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:erika', 'FN:Erika Muster', 'EMAIL:erika@example.test', 'END:VCARD', ''].join('\r\n')

test('all mail with a contact is listed across folders and opens in its folder', async ({ app, user, mailbox }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  await dav.put(`${book}erika.vcf`, card, 'text/vcard')
  await mailbox.seed('INBOX', [{ subject: 'From her', from: 'erika@example.test', text: 'hello' }, { subject: 'Unrelated', from: 'max@example.test', text: 'no' }])
  await mailbox.seed('Archive', [{ subject: 'To her long ago', to: 'erika@example.test', text: 'filed text' }])
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await app.getByRole('button', { name: 'All mail with Erika Muster' }).click()
  const dialog = app.getByRole('dialog', { name: 'Mail with Erika Muster' })
  await expect(dialog.getByRole('listitem')).toHaveCount(2)
  await expect(dialog).not.toContainText('Unrelated')
  await dialog.getByRole('button', { name: /To her long ago/ }).click()
  await expect(app.locator('.message-view .message-subject')).toHaveText('To her long ago')
  await expect(app.locator('.message-view')).toContainText('filed text')
})
