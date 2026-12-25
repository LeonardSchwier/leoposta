import { test, expect } from './fixtures'
import { openPreferences } from './helpers-actions'
import type { Page } from '@playwright/test'

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')

async function open(app: Page, subject: string) {
  await app.locator('.message-row').filter({ hasText: subject }).locator('.message-subject').click()
  await expect(app.locator('.message-view .message-subject')).toHaveText(subject)
}
async function setSwitch(app: Page, label: string, on: boolean) {
  await openPreferences(app, 'Privacy & Safety')
  const box = app.getByLabel(label)
  const saved = app.waitForResponse((r) => r.url().endsWith('/api/preferences') && r.request().method() === 'PUT')
  if (on) await box.check()
  else await box.uncheck()
  expect((await saved).status()).toBe(200)
  await app.getByRole('button', { name: 'Close preferences' }).click()
}

test('tracking protection: pixels and open-trackers are never requested, even after "Load images"; switched off they load', async ({ app, mailbox }) => {
  const requested: string[] = []
  await app.context().route(/\.example\.test\//, (route) => {
    requested.push(route.request().url())
    return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL })
  })
  await mailbox.seed('INBOX', [
    { subject: 'Newsletter with trackers', html: '<p>Hello</p><img src="https://img.example.test/logo.png" width="120" height="40" alt="Logo"><img src="https://track.example.test/p.gif" width="1" height="1" alt=""><img src="https://list.example.test/track/open.php?u=1" alt="">' },
    { subject: 'Second newsletter', html: '<p>Again</p><img src="https://track.example.test/q.gif" width="1" height="1" alt=""><img src="https://list.example.test/track/open.php?u=2" alt="">' },
  ])
  await app.reload()
  await open(app, 'Newsletter with trackers')
  await expect(app.getByTestId('trackers-blocked')).toHaveText('2 trackers blocked')
  await app.getByRole('button', { name: 'Load images' }).click()
  await expect.poll(() => requested.filter((u) => u.includes('logo.png')).length).toBe(1)
  await expect(app.locator('.html-body img')).toHaveCount(1)
  expect(requested.filter((u) => /p\.gif|track\/open/.test(u))).toEqual([])

  await setSwitch(app, 'Tracking protection', false)
  await open(app, 'Second newsletter')
  await expect(app.locator('.message-content').getByText('Again')).toBeVisible()
  await expect(app.getByTestId('trackers-blocked')).toHaveCount(0)
  await app.getByRole('button', { name: 'Load images' }).click()
  await expect.poll(() => requested.filter((u) => /q\.gif|open\.php\?u=2/.test(u)).length).toBe(2)
})

test('link protection: the dialog shows the real site, warns about a different link text and opens the cleaned address; switched off the link opens at once', async ({ app, mailbox }) => {
  await app.context().route(/(evil|shop)\.example\.test/, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>x</title>page' }))
  await mailbox.seed('INBOX', [{ subject: 'Your bank', html: '<p><a href="https://evil.example.test/login?utm_source=mail&session=7">https://www.bank.example/login</a></p><p><a href="https://shop.example.test/deal?fbclid=abc&id=3">Deal</a></p>' }])
  await app.reload()
  await open(app, 'Your bank')
  await app.locator('.html-body').getByText('https://www.bank.example/login').click()
  const dialog = app.getByRole('dialog', { name: 'Open Link' })
  await expect(dialog.locator('.link-host')).toHaveText('evil.example.test')
  await expect(dialog.locator('.link-url')).toHaveText('https://evil.example.test/login?session=7')
  await expect(dialog.locator('.link-warning')).toContainText('link text shows a different site')
  const openButton = dialog.getByRole('button', { name: 'Open', exact: true })
  const background = () => openButton.evaluate((el) => getComputedStyle(el).backgroundColor)
  const accentHover = await app.evaluate(() => {
    const probe = document.createElement('div')
    probe.style.background = 'var(--color-accent-hover)'
    document.body.appendChild(probe)
    const value = getComputedStyle(probe).backgroundColor
    probe.remove()
    return value
  })
  await openButton.hover()
  await expect.poll(background).toBe(accentHover)
  const popup = app.context().waitForEvent('page')
  await openButton.click()
  const page = await popup
  await page.waitForLoadState()
  expect(page.url()).toBe('https://evil.example.test/login?session=7')
  await page.close()
  await expect(dialog).toHaveCount(0)

  await setSwitch(app, 'Link protection', false)
  const direct = app.context().waitForEvent('page')
  await app.locator('.html-body').getByText('Deal').click()
  const shop = await direct
  await shop.waitForLoadState()
  expect(shop.url()).toBe('https://shop.example.test/deal?id=3')
  await expect(app.getByRole('dialog', { name: 'Open Link' })).toHaveCount(0)
  await shop.close()
})

test('link protection: a fake redirector or a script target is not followed, a real one shows the target site', async ({ app, mailbox }) => {
  const q = (t: string) => encodeURIComponent(t)
  await mailbox.seed('INBOX', [{ subject: 'Redirects', html: `<p><a href="https://google.evil.example.test/url?q=${q('https://shop.example.test/')}">Fake</a></p><p><a href="https://www.google.com/url?q=${q('javascript:alert(1)')}">Script</a></p><p><a href="https://www.google.com/url?q=${q('http://192.0.2.7/x')}">Real</a></p>` }])
  await app.reload()
  await open(app, 'Redirects')
  const dialog = app.getByRole('dialog', { name: 'Open Link' })
  for (const [text, host] of [['Fake', 'google.evil.example.test'], ['Script', 'www.google.com'], ['Real', '192.0.2.7']]) {
    await app.locator('.html-body').getByText(text).click()
    await expect(dialog.locator('.link-host')).toHaveText(host)
    await expect(dialog.getByText('This is a redirect')).toHaveCount(text === 'Real' ? 1 : 0)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
  }
})
