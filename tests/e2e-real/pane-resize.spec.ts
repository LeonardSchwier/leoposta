import type { Locator } from '@playwright/test'
import { test, expect, type Page } from './fixtures'
import { openRow, row } from './helpers-actions'

const width = async (page: Page, selector: string) => Math.round((await page.locator(selector).boundingBox())!.width)
const value = async (separator: Locator, name: string) => Number(await separator.getAttribute(name))

async function tabTo(page: Page, separator: Locator) {
  for (let i = 0; i < 80; i++) {
    if (await separator.evaluate((el) => el === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  await expect(separator).toBeFocused()
}

test('both pane separators are resized with the keyboard, show focus and keep the width', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Stays selected', text: 'Body.' }, { subject: 'Other', text: 'Body.' }])
  await app.setViewportSize({ width: 1280, height: 800 })
  await app.reload()
  await openRow(app, 'Stays selected')

  const folders = app.getByRole('separator', { name: 'Resize folder column' })
  await tabTo(app, folders)
  expect(await folders.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none')
  const start = await width(app, '.sidebar')
  await expect(folders).toHaveAttribute('aria-valuenow', String(start))
  await app.keyboard.press('ArrowRight')
  await app.keyboard.press('ArrowRight')
  await expect.poll(() => width(app, '.sidebar')).toBe(start + 32)
  await expect(folders).toHaveAttribute('aria-valuenow', String(start + 32))
  await app.keyboard.press('Home')
  await expect.poll(() => width(app, '.sidebar')).toBe(await value(folders, 'aria-valuemin'))
  await app.keyboard.press('End')
  await expect.poll(() => width(app, '.sidebar')).toBe(await value(folders, 'aria-valuemax'))
  await app.keyboard.press('Shift+ArrowLeft')
  const folderWidth = await value(folders, 'aria-valuenow')
  await expect.poll(() => width(app, '.sidebar')).toBe(folderWidth)

  const list = app.getByRole('separator', { name: 'Resize list column' })
  await list.focus()
  const listStart = await width(app, '.message-list-container')
  await app.keyboard.press('ArrowLeft')
  await expect.poll(() => width(app, '.message-list-container')).toBe(listStart - 16)
  await app.keyboard.press('ArrowUp')
  await app.keyboard.press('ArrowDown')
  await expect(app.locator('.message-view .message-subject')).toHaveText('Stays selected')

  await app.reload()
  await expect(row(app, 'Other')).toBeVisible()
  await expect.poll(() => width(app, '.sidebar')).toBe(folderWidth)
  await expect.poll(() => width(app, '.message-list-container')).toBe(listStart - 16)
  await expect(list).toHaveAttribute('aria-valuenow', String(listStart - 16))
})

test('a drag that is running when its pane goes away ends with it', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Drag', text: 'Body.' }])
  await app.setViewportSize({ width: 1280, height: 800 })
  await app.reload()
  await expect(row(app, 'Drag')).toBeVisible()
  const list = app.getByRole('separator', { name: 'Resize list column' })
  const box = (await list.boundingBox())!
  await app.mouse.move(box.x + box.width / 2, box.y + 200)
  await app.mouse.down()
  await app.mouse.move(box.x + 40, box.y + 200)
  expect(await app.evaluate(() => document.body.style.cursor)).toBe('col-resize')
  await app.keyboard.press('Control+k')
  await app.keyboard.type('Go to Calendar')
  await app.keyboard.press('Enter')
  await expect(list).toHaveCount(0)
  await expect.poll(() => app.evaluate(() => [document.body.style.cursor, document.body.style.userSelect])).toEqual(['', ''])
  await app.mouse.up()
})
