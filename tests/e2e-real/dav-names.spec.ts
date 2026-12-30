import { readFile } from 'node:fs/promises'
import { test, expect } from './fixtures'
import { Dav, ics, ymd } from './dav'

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
  let contents = Buffer.from(file)
  for (const round of [1, 2, 3]) {
    if (round === 3) {
      const download = app.waitForEvent('download')
      await app.getByRole('button', { name: 'Export Personal as .ics' }).click()
      contents = await readFile(await (await download).path())
      expect(contents.toString()).toContain('UID:a\\,b@example.test')
    }
    const done = app.waitForResponse((r) => r.url().includes('/api/calendar/import'))
    await input.setInputFiles({ name: `events-${round}.ics`, mimeType: 'text/calendar', buffer: contents })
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

test('an event whose UID has a semicolon keeps it when it is edited and moved to another calendar', async ({ app, user }) => {
  const dav = new Dav(user)
  const home = await dav.mkcalendar('personal', 'Personal')
  const work = await dav.mkcalendar('work', 'Work')
  const day = new Date(); day.setDate(14)
  await dav.put(`${home}odd.ics`, ics('a;b@example.test', [`DTSTART;VALUE=DATE:${ymd(day)}`, 'SUMMARY:Odd']), 'text/calendar')
  const stored = unfold(await dav.list(home))
  const uid = /^UID:(.*?)\r?$/m.exec(stored[0])![1]

  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  await app.locator('.chip', { hasText: 'Odd' }).click()
  await app.getByLabel('Title').fill('Odd edited')
  await app.getByRole('button', { name: 'Save changes' }).click()
  await expect(app.locator('.chip', { hasText: 'Odd edited' })).toBeVisible()
  expect(unfold(await dav.list(home)).map((c) => /^UID:(.*?)\r?$/m.exec(c)![1])).toEqual([uid])

  await app.locator('.chip', { hasText: 'Odd edited' }).click()
  await app.getByLabel('Target calendar').selectOption({ label: 'Work' })
  await app.getByRole('button', { name: 'Save changes' }).click()
  await expect(app.getByRole('dialog', { name: 'Edit event' })).toHaveCount(0)
  await expect.poll(async () => unfold(await dav.list(home)).length).toBe(0)
  expect(unfold(await dav.list(work)).map((c) => /^UID:(.*?)\r?$/m.exec(c)![1])).toEqual([uid])
})
