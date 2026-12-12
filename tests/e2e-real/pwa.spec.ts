import { test, expect } from './fixtures'
import { STATE_DIR } from './stateDir'
import { settled } from './settled'

test('service worker registers in the PWA build and not in the desktop build', async ({ app, desktop }) => {
  if (desktop) {
    await settled(app)
    const regs = await app.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)
    expect(regs, 'desktop build registered a service worker').toBe(0)
    expect(await app.locator('script[src*="registerSW"], link[rel=manifest]').count()).toBe(0)
    return
  }
  const scope = await app.evaluate(async () => (await navigator.serviceWorker.ready).scope)
  expect(new URL(scope).pathname).toBe('/')
})

test.describe('offline', () => {
  test.use({ allowApiErrors: [[/ERR_INTERNET_DISCONNECTED/, /net::ERR_FAILED/], { scope: 'test' }] })

  test('after one visit the shell opens without a network, and the list returns when it is back', { tag: '@service-worker' }, async ({ app, mailbox, context }) => {
    await mailbox.seed('INBOX', [{ subject: 'Read me offline', text: 'Body.' }])
    await app.evaluate(async () => { await navigator.serviceWorker.ready })
    await app.reload()
    await expect.poll(() => app.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    await expect(app.locator('.message-row', { hasText: 'Read me offline' })).toBeVisible()

    await context.setOffline(true)
    await app.reload()
    await expect(app.locator('.sidebar')).toBeVisible()
    await app.screenshot({ path: `${STATE_DIR}/ui/pwa/offline-shell.png` })

    await mailbox.seed('INBOX', [{ subject: 'Arrived while offline', text: 'hi' }])
    await context.setOffline(false)
    await expect(app.locator('.message-row', { hasText: 'Arrived while offline' })).toBeVisible()
    await expect(app.getByText(/Offline — showing/)).toHaveCount(0)
  })
})
