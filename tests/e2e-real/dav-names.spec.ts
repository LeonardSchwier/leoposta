import { test, expect } from './fixtures'
import { Dav, ymd } from './dav'

const unfold = (objects: Record<string, string>) => Object.values(objects).map((s) => s.replace(/\r?\n[ \t]/g, ''))

test('importing events whose UIDs cannot be file names stores each once, also when imported again', async ({ app, user }) => {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const now = new Date()
  const day = (d: number) => ymd(new Date(now.getFullYear(), now.getMonth(), d))
  const uids = ['a$b@example.test', 'urn:uuid:0f0f0f0f-1111-2222-3333-444444444444', 'series/2027@example.test', '.hidden@example.test', `${'long'.repeat(70)}@example.test`, 'a,b@example.test', 'a,c@example.test']
  const file = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//e2e//EN',
    ...uids.flatMap((uid, i) => ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20260101T000000Z', `DTSTART;VALUE=DATE:${day(11 + i)}`, `SUMMARY:Odd ${i}`, 'END:VEVENT']),
    'END:VCALENDAR', ''].join('\r\n')
  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  await expect(app.locator('.cal-item', { hasText: 'Personal' })).toBeVisible()
  const input = app.locator('input[type=file][accept*=".ics"]')
  for (const round of [1, 2]) {
    const done = app.waitForResponse((r) => r.url().includes('/api/calendar/import'))
    await input.setInputFiles({ name: `events-${round}.ics`, mimeType: 'text/calendar', buffer: Buffer.from(file) })
    expect(await (await done).json()).toMatchObject({ imported: uids.length, failed: [] })
    await expect(app.getByTestId('toast')).toContainText(`Imported ${uids.length} of ${uids.length}`)
    const copies = unfold(await dav.list(cal))
    expect(copies).toHaveLength(uids.length)
    for (const uid of uids) expect(copies.filter((c) => c.includes(`UID:${uid.replace(/[\\,;]/g, '\\$&')}\r\n`))).toHaveLength(1)
  }
  await expect(app.locator('.chip', { hasText: 'Odd 0' })).toBeVisible()
})

test('a contact with a UID that cannot be a file name is imported once, edited and deleted', async ({ app, user }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  const vcf = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:tag:example.test,2027:erika', 'FN:Erika Muster', 'EMAIL:erika@example.test', 'END:VCARD', ''].join('\r\n')
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await expect(app.locator('.c-item', { hasText: 'People' })).toBeVisible()
  const input = app.locator('input[type=file][accept*=".vcf"]')
  for (const round of [1, 2]) {
    const done = app.waitForResponse((r) => r.url().includes('/api/contacts/import'))
    await input.setInputFiles({ name: `people-${round}.vcf`, mimeType: 'text/vcard', buffer: Buffer.from(vcf) })
    expect(await (await done).json()).toMatchObject({ imported: 1, failed: [] })
    await expect(app.locator('.row .nm')).toHaveText(['Erika Muster'])
    expect(Object.keys(await dav.list(book))).toHaveLength(1)
  }
  await app.getByRole('button', { name: 'Edit contact Erika Muster' }).click()
  await app.getByLabel('Phone').fill('+49 30 2')
  await app.getByRole('button', { name: 'Save changes' }).click()
  await expect(app.locator('.row .d2', { hasText: '+49 30 2' })).toBeVisible()
  const cards = unfold(await dav.list(book))
  expect(cards).toHaveLength(1)
  expect(cards[0]).toContain('+49 30 2')

  app.once('dialog', (d) => d.accept())
  await app.getByRole('button', { name: 'Delete contact Erika Muster' }).click()
  await expect(app.locator('.row .nm')).toHaveCount(0)
  expect(await dav.list(book)).toEqual({})
})
