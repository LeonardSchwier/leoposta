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

type Calls = { __calls: { cmd: string; action: unknown }[] }

async function simulateShell(page: Page, opts: { probe: 'ok' | 'refused'; menu?: boolean }) {
  await page.addInitScript((o) => {
    const w = window as unknown as Record<string, unknown> & Calls
    w.__calls = []
    w.__LEOPOSTA_SHELL__ = {
      platform: 'linux', desktop: 'gnome', colorScheme: 'dark', accentRgb: null, accentName: 'green',
      contrast: 'normal', reducedMotion: false,
      font: { family: 'Adwaita Sans', sizePt: 11, textScale: 1 },
      monospaceFont: { family: 'Adwaita Mono', sizePt: 11, textScale: 1 },
      buttonLayout: { start: ['close'], end: ['minimize', 'maximize'] },
      titlebarActions: { double: 'toggle-maximize', middle: 'lower', right: 'menu' },
      overlayScrolling: true, windowState: 'normal', windowControls: true, focused: true,
    }
    w.__TAURI_INTERNALS__ = {
      invoke: (cmd: string, args: { action?: string }) => {
        w.__calls.push({ cmd, action: args?.action })
        if (args?.action === 'probe' && o.probe === 'refused') return Promise.reject('window_action not allowed')
        if (args?.action === 'menu') return Promise.resolve(o.menu === true)
        return Promise.resolve(true)
      },
    }
  }, opts)
}

const calls = (page: Page) => page.evaluate(() => (window as unknown as Calls).__calls.map((c) => `${c.cmd}:${c.action}`))

test('desktop shell: window controls and title-bar actions call the shell', async ({ page, account, desktop }) => {
  test.skip(!desktop, 'the desktop build only')
  void account
  await simulateShell(page, { probe: 'ok', menu: false })
  await page.goto('/')
  await expect(page.locator('.sidebar')).toBeVisible()
  const html = page.locator('html')
  await expect(html).toHaveAttribute('data-shell', 'desktop')
  await expect(html).toHaveAttribute('data-color-scheme', 'dark')
  await expect(html).toHaveAttribute('data-accent', 'green')
  await expect(html).toHaveAttribute('data-window-state', 'normal')

  await expect(page.getByTestId('window-controls-start').locator('button')).toHaveCount(1)
  await expect(page.getByTestId('window-controls-start').getByRole('button', { name: 'Close' })).toBeVisible()
  const end = page.getByTestId('window-controls-end')
  await expect(end.getByRole('button')).toHaveText(['', ''])
  await expect(end.getByRole('button', { name: 'Minimize' })).toBeVisible()
  await end.getByRole('button', { name: 'Maximize' }).click()
  await end.getByRole('button', { name: 'Minimize' }).click()
  expect(await calls(page)).toEqual(['window_action:probe', 'window_action:toggle-maximize', 'window_action:minimize'])

  await page.evaluate(() => {
    const w = window as unknown as { __LEOPOSTA_SHELL__: Record<string, unknown>, __leopostaShellUpdate: (p: unknown) => void }
    w.__leopostaShellUpdate({ ...w.__LEOPOSTA_SHELL__, windowState: 'maximized' })
  })
  await expect(html).toHaveAttribute('data-window-state', 'maximized')
  await expect(end.getByRole('button', { name: 'Restore' })).toBeVisible()
  expect(await rgb(page, '.app', 'border-top-left-radius')).toBe('0px')

  const title = page.getByTestId('main-title')
  await title.dblclick()
  await title.click({ button: 'middle' })
  await title.click({ button: 'right' })
  const menu = page.locator('.context-menu')
  await expect(menu.getByRole('menuitem')).toHaveText([/Minimize/, /Restore/, /Close/])
  await menu.getByRole('menuitem', { name: /Close/ }).click()
  await expect(menu).toHaveCount(0)
  expect((await calls(page)).slice(3)).toEqual([
    'window_action:toggle-maximize', 'window_action:lower', 'window_action:menu', 'window_action:close',
  ])

  const t = (await title.boundingBox())!
  await page.mouse.move(t.x + 5, t.y + 5)
  await page.mouse.down()
  await page.mouse.move(t.x + 40, t.y + 25, { steps: 4 })
  await page.mouse.up()
  const b = (await end.getByRole('button', { name: 'Minimize' }).boundingBox())!
  await page.mouse.move(b.x + 10, b.y + 10)
  await page.mouse.down()
  await page.mouse.move(b.x - 60, b.y + 30, { steps: 4 })
  await page.mouse.up()
  expect((await calls(page)).slice(7)).toEqual(['window_action:drag'])
})

test('desktop shell: no window controls when the shell refuses the IPC', async ({ page, account, desktop }) => {
  test.skip(!desktop, 'the desktop build only')
  void account
  await simulateShell(page, { probe: 'refused' })
  await page.goto('/')
  await expect(page.locator('.sidebar')).toBeVisible()
  await expect.poll(() => calls(page)).toEqual(['window_action:probe'])
  await expect(page.locator('.window-controls')).toHaveCount(0)
  await page.getByTestId('main-title').dblclick()
  expect(await calls(page)).toEqual(['window_action:probe'])
})
