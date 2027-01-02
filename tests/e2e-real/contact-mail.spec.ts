import { test, expect, mbox } from './fixtures'
import { Dav } from './dav'

const card = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:erika', 'FN:Erika Muster', 'EMAIL:erika@example.test', 'END:VCARD', ''].join('\r\n')

test('all mail with a contact is listed across folders and opens in its folder', async ({ app, user, mailbox }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  await dav.put(`${book}erika.vcf`, card, 'text/vcard')
  await mailbox.seed('INBOX', [{ subject: 'From her', from: 'erika@example.test', text: 'hello' }, { subject: 'Unrelated', from: 'max@example.test', text: 'no' }])
  await mailbox.with(async (client) => {
    const copy = await client.append('Sent', 'From: sender@example.test\r\nBcc: erika@example.test\r\nSubject: Private copy\r\n\r\nhidden')
    expect(copy).toBeTruthy()
    for (let i = 0; i < 100; i++) {
      await client.append('INBOX', 'From: jerika@example.test\r\nSubject: Substring\r\n\r\nother')
    }
  })
  await mailbox.seed('Archive', [{ subject: 'To her long ago', to: 'erika@example.test', text: 'filed text' }])
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await app.getByRole('button', { name: 'All mail with Erika Muster' }).click()
  const dialog = app.getByRole('dialog', { name: 'Mail with Erika Muster' })
  await expect(dialog.getByRole('listitem')).toHaveCount(3)
  await expect(dialog).toContainText('Private copy')
  await expect(dialog).toContainText('From her')
  await expect(dialog).not.toContainText('Unrelated')
  await dialog.getByRole('button', { name: /To her long ago/ }).click()
  await expect(app.locator('.message-view .message-subject')).toHaveText('To her long ago')
  await expect(app.locator('.message-view')).toContainText('filed text')
})

test('contact mail matches exact From, To, Cc and Bcc across addresses and marks only the opened folder UID read', async ({ app, user, mailbox }) => {
  const first = 'lina@example.test'
  const second = 'office@example.test'
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('participants', 'Participants')
  const person = [
    'BEGIN:VCARD', 'VERSION:3.0', 'UID:lina', 'FN:Lina Beispiel',
    `EMAIL;TYPE=HOME:${first}`, `EMAIL;TYPE=WORK:${second}`, 'END:VCARD', '',
  ].join('\r\n')
  await dav.put(`${book}lina.vcf`, person, 'text/vcard')
  await mailbox.seed('INBOX', [
    { subject: 'Direct sender', from: 'LINA@example.test', text: 'inbox body' },
    { subject: 'Partial mailbox', from: `extra${first}`, text: 'substring' },
    { subject: 'Body only', text: second },
  ])
  await mailbox.seed('Archive', [
    { subject: 'Filed carbon copy', cc: second, text: 'archive body' },
    { subject: 'Direct recipient', to: first, text: 'recipient body' },
  ])
  await mailbox.with(async client => {
    const raw = [`From: ${user}`, 'To: team@example.test', `Bcc: ${second}`, 'Subject: Blind sent copy', '', 'private'].join('\r\n')
    expect(await client.append(mbox('Sent'), raw)).toBeTruthy()
  })
  await mailbox.seed('Junk', [{ subject: 'Excluded junk', from: first }])
  await mailbox.seed('Trash', [{ subject: 'Excluded trash', to: second }])
  const folders = await mailbox.folders()
  for (const folder of ['Junk', 'Trash']) {
    expect(folders.find(entry => entry.path === mbox(folder))?.specialUse).toBe(`\\${folder}`)
  }

  const status = async () => {
    const rows = []
    for (const folder of ['INBOX', 'Archive', 'Sent', 'Junk', 'Trash']) {
      for (const message of await mailbox.messages(folder)) {
        rows.push({ folder, uid: message.uid, subject: message.subject, seen: message.flags.includes('\\Seen') })
      }
    }
    return rows
  }
  const before = await status()
  expect(before.map(row => row.subject)).toEqual([
    'Direct sender', 'Partial mailbox', 'Body only', 'Filed carbon copy', 'Direct recipient',
    'Blind sent copy', 'Excluded junk', 'Excluded trash',
  ])
  expect(before.every(row => !row.seen)).toBe(true)
  const selected = before.find(row => row.subject === 'Filed carbon copy')!
  expect(selected.uid).toBe(before[0].uid)
  expect(selected.folder).toBe('Archive')

  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await app.getByRole('button', { name: 'All mail with Lina Beispiel' }).click()
  const dialog = app.getByRole('dialog', { name: 'Mail with Lina Beispiel' })
  const results = dialog.getByRole('listitem')
  await expect(results).toHaveCount(4)
  for (const subject of ['Direct sender', 'Filed carbon copy', 'Direct recipient', 'Blind sent copy']) {
    await expect(results.getByText(subject, { exact: true })).toBeVisible()
  }
  await expect(status()).resolves.toEqual(before)
  await dialog.getByRole('button', { name: /Filed carbon copy/ }).click()
  await expect(app.locator('.message-view .message-subject')).toHaveText(selected.subject)
  await expect(app.locator('.message-view')).toContainText('archive body')
  await expect.poll(status).toEqual(before.map(row => ({ ...row, seen: row === selected })))
})
