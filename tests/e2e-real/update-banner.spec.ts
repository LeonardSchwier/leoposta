import { test, expect } from './fixtures'
import type { Page } from '@playwright/test'

type Win = { __calls: string[], __relaunchFails: boolean }

async function desktopShell(app: Page) {
  await app.addInitScript(() => {
    const w = window as unknown as Record<string, unknown> & Win
    w.__calls = []
    w.__relaunchFails = false
    w.__TAURI_INTERNALS__ = {
      invoke: (cmd: string) => {
        w.__calls.push(cmd)
        if (cmd === 'relaunch' && w.__relaunchFails) return Promise.reject('Leoposta is not installed in the usual place. Close it and start it again.')
        return Promise.resolve(true)
      },
    }
  })
}

const focus = (app: Page) => app.evaluate(() => window.dispatchEvent(new Event('focus')))

test('after an update the desktop app offers Restart; Later waits for the next version; a failed restart says what to do', async ({ app, account }) => {
  void account
  let versions = { running: '0596f49837a8', installed: '0596f49837a8' }
  await app.route('**/api/version', (route) => route.fulfill({ json: versions }))
  await app.clock.install()
  await desktopShell(app)
  await app.reload()
  await expect(app.locator('.sidebar')).toBeVisible()
  const banner = app.getByTestId('update-ready')

  await focus(app)
  await expect(banner).toHaveCount(0)

  versions = { running: '0596f49837a8', installed: 'b64fa4e6bf32' }
  await focus(app)
  await expect(banner).toHaveCount(0)
  await app.clock.fastForward('10:01')
  await focus(app)
  await expect(banner).toContainText('Leoposta has been updated. Restart to use the new version.')

  await banner.getByRole('button', { name: 'Later' }).click()
  await expect(banner).toHaveCount(0)
  await app.clock.fastForward('10:01')
  await focus(app)
  await expect(banner).toHaveCount(0)

  versions = { running: '0596f49837a8', installed: 'c0ffee123456' }
  await app.clock.fastForward('10:01')
  await app.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(banner).toBeVisible()

  await app.evaluate(() => { (window as unknown as Win).__relaunchFails = true })
  await banner.getByRole('button', { name: 'Restart' }).click()
  await expect(banner).toContainText('Leoposta is not installed in the usual place. Close it and start it again.')
  await app.evaluate(() => { (window as unknown as Win).__relaunchFails = false })
  await banner.getByRole('button', { name: 'Restart' }).click()
  await expect.poll(() => app.evaluate(() => (window as unknown as Win).__calls.filter((c) => c === 'relaunch').length)).toBe(2)
})

test('the browser app never asks the desktop shell or the version route', async ({ app, account }) => {
  void account
  let asked = 0
  await app.route('**/api/version', (route) => { asked++; return route.fulfill({ json: { running: '0596f49837a8', installed: 'b64fa4e6bf32' } }) })
  await app.reload()
  await expect(app.locator('.sidebar')).toBeVisible()
  await focus(app)
  await expect(app.getByTestId('update-ready')).toHaveCount(0)
  expect(asked).toBe(0)
})
