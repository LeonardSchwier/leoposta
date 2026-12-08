import { test, expect, type Page } from './fixtures'
import { flagsOf, openRow, row } from './helpers-actions'

const rgb = (page: Page, selector: string, prop = 'background-color') =>
  page.locator(selector).first().evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop)

test('GNOME skin in the browser: attributes, header bars, colours, no window controls', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [
    { subject: 'Native one', text: 'First.' },
    { subject: 'Native two', text: 'Second.' },
  ])
  await app.reload()
  const html = app.locator('html')
  await expect(html).toHaveAttribute('data-platform', 'gnome')
  await expect(html).toHaveAttribute('data-shell', 'browser')
  await expect(html).toHaveAttribute('data-color-scheme', 'light')
  await expect(html).toHaveAttribute('data-accent', 'blue')

  const main = app.locator('header.main-headerbar')
  await expect(main).toBeVisible()
  expect(Math.round((await main.boundingBox())!.height)).toBe(46)
  await expect(app.locator('header.sidebar-headerbar')).toBeVisible()
  await expect(app.getByTestId('main-title')).toHaveText('Inbox')
  await expect(main).toContainText('2 unread')
  expect(await rgb(app, '.main-headerbar')).toBe('rgb(255, 255, 255)')
  expect(await rgb(app, '.sidebar')).toBe('rgb(235, 235, 237)')

  await expect(app.locator('.window-controls')).toHaveCount(0)

  await openRow(app, 'Native one')
  await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Native one')).toContain('\\Seen')
  await expect(main).toContainText('1 unread')
})

test('GNOME skin follows the system dark style', async ({ page, account }) => {
  void account
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  await expect(page.locator('.sidebar')).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'dark')
  expect(await rgb(page, '.main-headerbar')).toBe('rgb(46, 46, 50)')
  expect(await rgb(page, '.sidebar')).toBe('rgb(46, 46, 50)')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'light')
  expect(await rgb(page, '.main-headerbar')).toBe('rgb(255, 255, 255)')
})

test('GNOME sidebar and message rows: symbolic icons, neutral selection, unread dot and star act on the server', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [
    { subject: 'Row read later', text: 'One.' },
    { subject: 'Row starred later', text: 'Two.' },
  ])
  await app.reload()
  const sidebar = app.locator('.sidebar')
  const inbox = sidebar.locator('.folder-item').filter({ has: app.locator('[data-icon="inbox"]') })
  await expect(inbox).toBeVisible()
  expect(await sidebar.textContent()).not.toMatch(/\p{Extended_Pictographic}/u)
  expect(Math.round((await inbox.boundingBox())!.height)).toBe(36)
  await expect(inbox).toHaveCSS('border-radius', '9px')
  await expect(inbox.locator('.badge')).toHaveText('2')
  await expect(inbox.locator('.badge')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(sidebar.locator('.section-label').first()).toHaveCSS('text-transform', 'none')

  const read = row(app, 'Row read later')
  const starred = row(app, 'Row starred later')
  await expect(read.locator('.unread-dot')).toHaveCSS('background-color', 'rgb(53, 132, 228)')
  await expect(read.locator('.sender-name')).toHaveCSS('font-weight', '700')
  expect(await app.locator('.message-list').textContent()).not.toMatch(/\p{Extended_Pictographic}/u)

  await openRow(app, 'Row read later')
  await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Row read later')).toContain('\\Seen')
  await expect(read.locator('.unread-dot')).toHaveCount(0)
  await expect(read.locator('.sender-name')).toHaveCSS('font-weight', '400')
  await expect(read).not.toHaveCSS('box-shadow', /rgb/)
  await expect(inbox.locator('.badge')).toHaveText('1')

  const star = starred.locator('.star-btn')
  await expect(star).toHaveCSS('opacity', '0')
  await starred.hover()
  await expect(star).toHaveCSS('opacity', '1')
  await star.click()
  await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Row starred later')).toContain('\\Flagged')
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  await expect(star.locator('[data-icon="starred"]')).toBeVisible()
  await app.mouse.move(1, 1)
  await expect(star).toHaveCSS('opacity', '1')
  await expect(star).toHaveCSS('color', 'rgb(245, 194, 17)')
  await expect(starred.locator('.unread-dot')).toBeVisible()

  await sidebar.getByRole('button', { name: 'New Message' }).click()
  await expect(app.getByRole('dialog', { name: 'Compose message' })).toBeVisible()
})
