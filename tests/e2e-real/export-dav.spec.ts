import fs from 'node:fs'
import type { Download, Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { Dav, ics, ymd } from './dav'

const open = async (app: Page, section: 'Calendar' | 'Contacts') => {
  await app.locator('.sidebar').getByRole('button', { name: new RegExp(section) }).click()
  await expect(app.locator(section === 'Calendar' ? '.calendar' : '.contacts')).toBeVisible()
}

const read = async (download: Download) => fs.readFileSync(await download.path(), 'utf8')
const count = (text: string, mark: string) => text.split(mark).length - 1

test('a calendar exports to one .ics that can be imported again', async ({ app, user }) => {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const copy = await dav.mkcalendar('copy', 'Copy')
  const y = new Date().getFullYear()
  const day = (dd: number) => ymd(new Date(y, 5, dd))
  await dav.put(`${cal}one.ics`, ics('ex-one', [`DTSTART;VALUE=DATE:${day(3)}`, `DTEND;VALUE=DATE:${day(4)}`, 'SUMMARY:Sommerfest Köln']), 'text/calendar')
  await dav.put(`${cal}old.ics`, ics('ex-old', ['DTSTART;VALUE=DATE:19990101', 'DTEND;VALUE=DATE:19990102', 'SUMMARY:Long ago']), 'text/calendar')
  await open(app, 'Calendar')

  const waiting = app.waitForEvent('download')
  await app.getByRole('button', { name: 'Export Personal as .ics' }).click()
  const download = await waiting
  expect(download.suggestedFilename()).toBe('Personal.ics')
  const text = await read(download)
  expect(count(text, 'BEGIN:VCALENDAR')).toBe(1)
  expect(count(text, 'BEGIN:VEVENT')).toBe(2)
  expect(text).toContain('SUMMARY:Sommerfest Köln')
  expect(text).toContain('SUMMARY:Long ago')

  await app.getByRole('checkbox', { name: 'Personal' }).uncheck()
  await app.locator('.cal-import input[type=file]').setInputFiles({ name: 'Personal.ics', mimeType: 'text/calendar', buffer: Buffer.from(text) })
  await expect(app.getByTestId('toast')).toContainText('Imported 2 of 2')
  const stored = Object.values(await dav.list(copy)).join('')
  expect(stored).toContain('UID:ex-one')
  expect(stored).toContain('UID:ex-old')
})

test('an address book exports to one .vcf with every card', async ({ app, user }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  const card = (uid: string, name: string) => ['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}`, `FN:${name}`, `EMAIL:${uid}@example.test`, 'END:VCARD', ''].join('\r\n')
  await dav.put(`${book}a.vcf`, card('erika', 'Erika Muster'), 'text/vcard')
  await dav.put(`${book}b.vcf`, card('zoe', 'Zoë Example'), 'text/vcard')
  await open(app, 'Contacts')
  await app.locator('.c-item', { hasText: 'People' }).click()
  await expect(app.locator('.row .nm', { hasText: 'Erika Muster' })).toBeVisible()

  const waiting = app.waitForEvent('download')
  await app.getByRole('button', { name: 'Export .vcf' }).click()
  const download = await waiting
  expect(download.suggestedFilename()).toBe('People.vcf')
  const text = await read(download)
  expect(count(text, 'BEGIN:VCARD')).toBe(2)
  expect(count(text, 'END:VCARD')).toBe(2)
  expect(text).toContain('FN:Zoë Example')
  expect(text).toContain('erika@example.test')
})

test.describe('an empty collection', () => {
  test.use({ allowApiErrors: [['GET /api/contacts/export', /status of 404/], { scope: 'test' }] })
  test('says so instead of saving an empty file', async ({ app, user }) => {
    const dav = new Dav(user)
    await dav.mkaddressbook('people', 'People')
    await open(app, 'Contacts')
    await app.locator('.c-item', { hasText: 'People' }).click()
    let downloads = 0
    app.on('download', () => downloads++)
    await app.getByRole('button', { name: 'Export .vcf' }).click()
    await expect(app.getByTestId('toast')).toContainText('This address book is empty')
    expect(downloads).toBe(0)
  })
})
