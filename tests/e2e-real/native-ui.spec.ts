import { test, expect, type Page } from './fixtures'
import { flagsOf, openRow } from './helpers-actions'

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
