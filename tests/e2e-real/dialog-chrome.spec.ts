import type { Page } from '@playwright/test'
import { test, expect, type Mailbox } from './fixtures'
import { openCompose } from './helpers-sending'

const style = (page: Page, selector: string, prop: string) =>
  page.locator(selector).first().evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop)

async function openShell(page: Page, mailbox: Mailbox, colorScheme: 'light' | 'dark') {
  await mailbox.seed('INBOX', [{ subject: 'Behind the dialog' }])
  await page.addInitScript((scheme) => {
    const w = window as unknown as Record<string, unknown>
    w.__LEOPOSTA_SHELL__ = {
      platform: 'linux', desktop: 'gnome', colorScheme: scheme, accentRgb: null, accentName: 'blue',
      contrast: 'normal', reducedMotion: true,
      font: { family: 'Adwaita Sans', sizePt: 11, textScale: 1 },
      monospaceFont: { family: 'Adwaita Mono', sizePt: 11, textScale: 1 },
      buttonLayout: { start: [], end: ['close'] },
      titlebarActions: { double: 'toggle-maximize', middle: 'none', right: 'menu' },
      overlayScrolling: true, windowState: 'normal', windowControls: true, focused: true,
    }
    w.__TAURI_INTERNALS__ = { invoke: () => Promise.resolve(true) }
  }, colorScheme)
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
  await expect(page.locator('.message-list')).toBeVisible()
}

test('desktop shell: no scrollbar behind an open dialog is painted', async ({ page, account, mailbox }) => {
  void account
  await openShell(page, mailbox, 'light')
  const bar = (selector: string) => style(page, selector, 'scrollbar-width')
  expect(await bar('.message-list')).toBe('auto')

  await openCompose(page)
  expect(await bar('.message-list')).toBe('none')
  expect(await bar('.compose-body')).toBe('auto')
  await page.getByRole('button', { name: 'Close compose (Esc)' }).click()
  await expect(page.locator('.modal.compose')).toHaveCount(0)
  expect(await bar('.message-list')).toBe('auto')

  await page.setViewportSize({ width: 700, height: 700 })
  await page.getByRole('button', { name: 'Show sidebar' }).click()
  await expect(page.locator('.sidebar-scrim')).toBeVisible()
  expect(await bar('.message-list')).toBe('none')
})

for (const scheme of ['light', 'dark'] as const) {
  test(`desktop shell ${scheme}: Sign and Encrypt differ clearly between off and on`, async ({ page, account, mailbox }) => {
    void account
    await openShell(page, mailbox, scheme)
    await openCompose(page)
    for (const name of ['Sign', 'Encrypt']) {
      const box = page.getByRole('checkbox', { name })
      const selector = `.pgp-toggle:has-text("${name}") input`
      await expect(box).not.toBeChecked()
      expect(await style(page, selector, 'appearance')).toBe('none')
      await expect(box).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      await box.check()
      await expect(box).toHaveCSS('background-color', 'rgb(53, 132, 228)')
    }
  })
}
