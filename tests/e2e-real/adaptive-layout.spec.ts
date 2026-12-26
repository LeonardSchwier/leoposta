import { test, expect, type Page } from './fixtures'
import { openRow, row } from './helpers-actions'

const box = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!

test('wide layout: the list and the reading pane each have a header bar; the message actions sit in the reading one', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Wide mail', text: 'Body.' }])
  await app.setViewportSize({ width: 1280, height: 800 })
  await app.reload()
  await expect(app.locator('header.list-headerbar').getByTestId('main-title')).toHaveText('Inbox')
  await expect(app.locator('header.reading-headerbar')).toBeVisible()
  await openRow(app, 'Wide mail')
  await expect(app.locator('header.reading-headerbar').getByRole('toolbar', { name: 'Message actions' })).toBeVisible()
  const list = await box(app, 'header.list-headerbar')
  const reading = await box(app, 'header.reading-headerbar')
  expect(Math.round(list.y)).toBe(Math.round(reading.y))
  expect(reading.x).toBeGreaterThanOrEqual(list.x + list.width - 1)
  await expect(app.getByRole('button', { name: 'Show sidebar' })).toHaveCount(0)
})

test('medium layout: the folder pane is an overlay that closes on selection and with Escape; a move reaches the server', async ({ app, mailbox }) => {
  await mailbox.createFolder('Projects')
  await mailbox.seed('INBOX', [{ subject: 'Medium stays', text: 'Body.' }])
  await mailbox.seed('Projects', [{ subject: 'Medium project', text: 'Body.' }])
  await app.setViewportSize({ width: 700, height: 800 })
  await app.reload()
  const sidebar = app.locator('.sidebar')
  const toggle = app.getByRole('button', { name: 'Show sidebar' })
  await expect(sidebar).toBeHidden()
  await expect(row(app, 'Medium stays')).toBeVisible()

  await toggle.click()
  await expect(sidebar).toBeVisible()
  await app.keyboard.press('Escape')
  await expect(sidebar).toBeHidden()
  await expect(toggle).toBeFocused()

  await toggle.click()
  await sidebar.locator('.folder-open', { hasText: 'Projects' }).click()
  await expect(sidebar).toBeHidden()
  await expect(app.getByTestId('main-title')).toHaveText('Projects')
  await openRow(app, 'Medium project')
  const list = await box(app, '.message-list-container')
  const view = await box(app, '.message-view')
  expect(view.x).toBeGreaterThanOrEqual(list.x + list.width - 1)
  expect(view.x + view.width).toBeLessThanOrEqual(701)

  await app.locator('header.reading-headerbar').getByRole('button', { name: 'Archive' }).click()
  await mailbox.waitFor('Archive', (ms) => ms.some((m) => m.subject === 'Medium project'))
  await mailbox.waitFor('Projects', (ms) => !ms.some((m) => m.subject === 'Medium project'))
})

test('narrow layout: folders, list and message are one stack; the actions are a bottom bar and Delete reaches the server', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Narrow gone', text: 'Body.' }, { subject: 'Narrow stays', text: 'Body.' }])
  await app.setViewportSize({ width: 420, height: 800 })
  await app.reload()
  await expect(row(app, 'Narrow stays')).toBeVisible()

  await app.getByRole('button', { name: 'Show sidebar' }).click()
  const sidebar = app.locator('.sidebar')
  await expect.poll(async () => Math.round((await box(app, '.sidebar')).width)).toBe(420)
  await sidebar.getByRole('button', { name: 'Hide sidebar' }).click()
  await expect(sidebar).toBeHidden()

  await openRow(app, 'Narrow gone')
  await expect(app.locator('.message-list-container')).toBeHidden()
  const bar = app.locator('.reading-bottombar')
  const bounds = await box(app, '.reading-bottombar')
  expect(Math.round(bounds.y + bounds.height)).toBe(800)
  await bar.getByRole('button', { name: 'Delete' }).click()
  await mailbox.waitFor('Trash', (ms) => ms.some((m) => m.subject === 'Narrow gone'))
  await mailbox.waitFor('INBOX', (ms) => ms.length === 1)

  await app.getByRole('button', { name: 'Back to message list' }).click()
  await expect(app.locator('.message-view')).toHaveCount(0)
  await expect(row(app, 'Narrow stays')).toBeVisible()
  await app.getByRole('button', { name: 'New Message' }).click()
  await expect(app.getByRole('dialog', { name: 'Compose message' })).toBeVisible()
})
