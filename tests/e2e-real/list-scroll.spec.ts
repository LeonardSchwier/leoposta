import { test, expect } from './fixtures'

test('arrow keys move the selection and the list follows it, down and up, past the visible rows', async ({ app, mailbox }) => {
  await app.setViewportSize({ width: 1280, height: 700 })
  await mailbox.seed('INBOX', Array.from({ length: 40 }, (_, i) => ({ subject: `Mail ${String(i).padStart(2, '0')}`, text: `body ${i}`, date: new Date(Date.UTC(2026, 11, 1, 12, 40 - i)) })))
  await app.reload()
  const list = app.locator('.message-list')
  const row = (n: number) => app.locator('.message-row').filter({ hasText: `Mail ${String(n).padStart(2, '0')}` })
  await expect(row(0)).toBeVisible()
  await row(0).locator('.message-subject').click()
  await expect(app.locator('.message-view .message-subject')).toHaveText('Mail 00')

  const inView = async (n: number) => row(n).evaluate((el, box) => {
    const r = el.getBoundingClientRect()
    const l = (box as HTMLElement).getBoundingClientRect()
    return r.top >= l.top - 1 && r.bottom <= l.bottom + 1
  }, await list.elementHandle())

  for (let n = 1; n <= 25; n++) {
    await app.keyboard.press('ArrowDown')
    await expect(app.locator('.message-view .message-subject')).toHaveText(`Mail ${String(n).padStart(2, '0')}`)
    await expect.poll(() => inView(n), { message: `Mail ${n} is visible after ArrowDown` }).toBe(true)
  }
  expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)

  for (let n = 24; n >= 0; n--) {
    await app.keyboard.press('ArrowUp')
    await expect(app.locator('.message-view .message-subject')).toHaveText(`Mail ${String(n).padStart(2, '0')}`)
    await expect.poll(() => inView(n), { message: `Mail ${n} is visible after ArrowUp` }).toBe(true)
  }
  expect(await list.evaluate((el) => el.scrollTop)).toBe(0)
})
