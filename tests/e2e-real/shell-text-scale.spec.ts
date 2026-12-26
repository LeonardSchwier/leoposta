import { test, expect, type Page } from './fixtures'

const payload = (textScale: number) => ({
  platform: 'linux', desktop: 'gnome', colorScheme: 'light', accentRgb: null, accentName: 'blue',
  contrast: 'normal', reducedMotion: false,
  font: { family: 'Adwaita Sans', sizePt: 12, textScale },
  monospaceFont: { family: 'Adwaita Mono', sizePt: 11, textScale: 1 },
  buttonLayout: { start: [], end: [] },
  titlebarActions: { double: 'none', middle: 'none', right: 'none' },
  overlayScrolling: true, windowState: 'normal', windowControls: false, focused: true,
})

const bodySize = (page: Page) => page.locator('body').evaluate((el) => getComputedStyle(el).fontSize)

test('desktop shell: a text scale other than 1 changes the base font size, live', async ({ page, account }) => {
  void account
  await page.addInitScript((p) => { (window as unknown as Record<string, unknown>).__LEOPOSTA_SHELL__ = p }, payload(1.5))
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Show sidebar' })).toBeVisible()
  await expect(page.locator('.sidebar')).toBeHidden()
  await expect(page.locator('html')).toHaveAttribute('data-platform', 'gnome')
  expect(await bodySize(page)).toBe('24px')
  await page.evaluate((p) => (window as unknown as { __leopostaShellUpdate: (x: unknown) => void }).__leopostaShellUpdate(p), payload(1))
  expect(await bodySize(page)).toBe('16px')
  await expect(page.locator('.sidebar')).toBeVisible()
})
