import { test, expect } from './fixtures'
import { openMessage } from './helpers-reading'
import { openPreferences } from './helpers-actions'

const PHISH = '<div style="background:#0b3d91;color:#fff;font-family:Georgia;padding:30px"><span style="display:none">Hidden preheader text</span><h1 style="color:#ffd700">Account notice</h1><table width="600"><tr><td style="color:#fff">Please confirm your details.</td><td><a href="https://evil.example.test/">Confirm</a></td></tr></table></div>'

test('simplified view: the mail\'s colours and hidden text are gone, "Show Original Formatting" brings the original for this mail; switched off mail shows as sent', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Account notice', html: PHISH }, { subject: 'Other mail', html: '<p style="color:#ff0000">red text</p>' }])
  await openMessage(app, 'Account notice')
  const html = app.getByTestId('html-body')
  await expect(app.getByText('Simplified view', { exact: true })).toBeVisible()
  await expect(html).toContainText('Please confirm your details.')
  await expect(html.getByRole('link', { name: 'Confirm' })).toBeVisible()
  await expect(html).not.toContainText('Hidden preheader text')
  expect(await html.locator('[style], [bgcolor], [width], font, table').count()).toBe(0)
  const heading = html.getByRole('heading', { name: 'Account notice' })
  const own = await heading.evaluate((el) => getComputedStyle(el).color)
  expect(own).not.toBe('rgb(255, 215, 0)')
  const size = (l: typeof heading) => l.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
  expect(await size(heading)).toBeGreaterThan(1.3 * await size(html.getByText('Please confirm your details.')))

  await app.getByRole('button', { name: 'Show Original Formatting' }).click()
  await expect(app.getByText('Original formatting', { exact: true })).toBeVisible()
  await expect.poll(() => heading.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(255, 215, 0)')
  expect(await html.locator('span').filter({ hasText: 'Hidden preheader text' }).isVisible()).toBe(false)

  await openMessage(app, 'Other mail', { reload: false })
  await expect(app.getByText('Simplified view', { exact: true })).toBeVisible()
  const red = app.getByTestId('html-body').getByText('red text')
  expect(await red.evaluate((el) => getComputedStyle(el).color)).not.toBe('rgb(255, 0, 0)')

  await app.getByRole('button', { name: 'Show Original Formatting' }).click()
  await app.getByRole('button', { name: 'Show Simplified View' }).click()
  await expect(app.getByText('Simplified view', { exact: true })).toBeVisible()

  await openPreferences(app, 'Privacy & Safety')
  const saved = app.waitForResponse((r) => r.url().endsWith('/api/preferences') && r.request().method() === 'PUT')
  await app.getByLabel('Simplified view').uncheck()
  expect((await saved).status()).toBe(200)
  await app.getByRole('button', { name: 'Close preferences' }).click()
  await expect(app.getByRole('button', { name: 'Show Original Formatting' })).toHaveCount(0)
  await expect.poll(() => app.getByTestId('html-body').getByText('red text').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(255, 0, 0)')
  await app.reload()
  await openMessage(app, 'Account notice', { reload: false })
  await expect(app.getByTestId('html-body').getByRole('heading', { name: 'Account notice' })).toHaveCSS('color', 'rgb(255, 215, 0)')
})
