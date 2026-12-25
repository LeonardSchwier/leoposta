import { test, expect } from './fixtures'

test('Shift-click selects every mail between the first click and the second; the action then hits exactly those', async ({ app, mailbox }) => {
  await app.setViewportSize({ width: 1280, height: 900 })
  await mailbox.seed('INBOX', Array.from({ length: 10 }, (_, i) => ({ subject: `Mail ${String(i).padStart(2, '0')}`, text: `body ${i}`, date: new Date(Date.UTC(2026, 11, 1, 12, 40 - i)) })))
  await app.reload()
  const row = (n: number) => app.locator('.message-row').filter({ hasText: `Mail ${String(n).padStart(2, '0')}` })
  const selected = async () => {
    const out: number[] = []
    for (let n = 0; n < 10; n++) if ((await row(n).getAttribute('aria-selected')) === 'true') out.push(n)
    return out
  }
  await expect(row(0)).toBeVisible()

  await row(2).locator('.message-subject').click()
  await expect.poll(selected).toEqual([2])
  await row(5).locator('.message-subject').click({ modifiers: ['Shift'] })
  await expect.poll(selected).toEqual([2, 3, 4, 5])
  await expect(app.locator('.message-view .message-subject')).toHaveText('Mail 05')

  await row(0).locator('.message-subject').click({ modifiers: ['Shift'] })
  await expect.poll(selected).toEqual([0, 1, 2])

  await row(7).locator('.message-subject').click()
  await expect.poll(selected).toEqual([7])
  await row(4).locator('.message-subject').click({ modifiers: ['Shift'] })
  await expect.poll(selected).toEqual([4, 5, 6, 7])
  expect(await app.evaluate(() => (window.getSelection()?.toString() ?? '').length)).toBe(0)

  await app.keyboard.press('d')
  await expect.poll(async () => (await mailbox.waitFor('INBOX', (m) => m)).map((m) => m.subject).sort()).toEqual(['Mail 00', 'Mail 01', 'Mail 02', 'Mail 03', 'Mail 08', 'Mail 09'])
  const trash = await mailbox.waitFor('Trash', (m) => (m.length >= 4 ? m : null))
  expect(trash.map((m) => m.subject).sort()).toEqual(['Mail 04', 'Mail 05', 'Mail 06', 'Mail 07'])
})

test('Ctrl-click toggles single rows, and Shift-click still ranges after a delete', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', Array.from({ length: 5 }, (_, i) => ({ subject: `Row ${i}`, text: `body ${i}`, date: new Date(Date.UTC(2026, 11, 1, 12, 40 - i)) })))
  await app.reload()
  const subject = (n: number) => app.locator('.message-row').filter({ hasText: `Row ${n}` }).locator('.message-subject')
  const selected = app.locator('.message-row.selected .message-subject')

  await subject(0).click()
  await subject(2).click({ modifiers: ['Control'] })
  await expect(selected).toHaveText(['Row 0', 'Row 2'])
  await subject(2).click({ modifiers: ['Control'] })
  await expect(selected).toHaveText(['Row 0'])

  await app.keyboard.press('d')
  await expect(selected).toHaveText(['Row 1'])
  await subject(3).click({ modifiers: ['Shift'] })
  await expect(selected).toHaveText(['Row 1', 'Row 2', 'Row 3'])
})
