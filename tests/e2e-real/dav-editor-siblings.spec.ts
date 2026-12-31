import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { Dav } from './dav'

async function holdResponse(app: Page, pattern: string) {
  let release!: () => void
  const released = new Promise<void>(resolve => { release = resolve })
  let ready = false
  await app.route(pattern, async route => {
    const response = await route.fetch()
    ready = true
    await released
    await route.fulfill({ response })
  }, { times: 1 })
  return { release, wait: () => expect.poll(() => ready, { timeout: 20_000 }).toBe(true) }
}

test('a completed task cannot reopen from the old row during its refresh', async ({ app, user }) => {
  const dav = new Dav(user)
  const list = await dav.mkcalendar('garden', 'Garden', 'VTODO')
  const path = list + 'water.ics'
  await dav.put(path, [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//e2e//EN', 'BEGIN:VTODO', 'UID:water',
    'DTSTAMP:20260101T000000Z', 'SUMMARY:Water plants', 'STATUS:NEEDS-ACTION',
    'END:VTODO', 'END:VCALENDAR', '',
  ].join('\r\n'), 'text/calendar')
  await app.locator('.sidebar').getByRole('button', { name: /Tasks/ }).click()
  const row = app.getByRole('button', { name: 'Water plants', exact: true })
  await expect(row).toBeVisible()
  const refresh = await holdResponse(app, '**/api/tasks?list=**')
  try {
    await app.getByRole('checkbox', { name: 'Done: Water plants' }).click()
    await refresh.wait()
    await expect(row).toHaveCount(0)
  } finally {
    refresh.release()
  }
  await app.getByRole('button', { name: 'Completed (1)' }).click()
  await expect(app.getByRole('checkbox', { name: 'Done: Water plants' })).toBeChecked()
  await row.click()
  const editor = app.getByRole('dialog', { name: 'Task' })
  await editor.getByLabel('Title').fill('Water garden')
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(editor).toHaveCount(0)
  const tasks = await dav.list(list)
  expect(Object.keys(tasks)).toEqual([path])
  expect(tasks[path]).toContain('STATUS:COMPLETED')
  expect(tasks[path]).toContain('SUMMARY:Water garden')
})

test('an accepted contact write protects its editor until the refreshed address book replaces the row', async ({ app, user }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  const path = book + 'example.vcf'
  await dav.put(path, [
    'BEGIN:VCARD', 'VERSION:3.0', 'UID:example', 'FN:Erika Muster', 'NOTE:Original', 'END:VCARD', '',
  ].join('\r\n'), 'text/vcard')
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await app.getByRole('button', { name: 'Edit contact Erika Muster' }).click()
  const editor = app.getByRole('dialog', { name: 'Edit contact' })
  await editor.getByLabel('Name').fill('Erika Sommer')
  const write = await holdResponse(app, '**/api/contact')
  const refresh = await holdResponse(app, '**/api/contacts?book=**')
  try {
    await editor.getByRole('button', { name: 'Save changes' }).click()
    await write.wait()
    await app.keyboard.press('Escape')
    await expect(editor).toBeVisible()
    await expect(editor.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    write.release()
    await refresh.wait()
    await expect(app.getByRole('button', { name: 'Edit contact Erika Muster' })).toHaveCount(0)
  } finally {
    write.release()
    refresh.release()
  }
  await app.getByRole('button', { name: 'Edit contact Erika Sommer' }).click()
  await editor.getByLabel('Notes').fill('Later change')
  await editor.getByRole('button', { name: 'Save changes' }).click()
  await expect(editor).toHaveCount(0)
  const cards = await dav.list(book)
  expect(Object.keys(cards)).toEqual([path])
  expect(cards[path]).toContain('FN:Erika Sommer')
  expect(cards[path]).toContain('NOTE:Later change')
})
