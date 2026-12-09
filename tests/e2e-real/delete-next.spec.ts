import { test, expect } from './fixtures'

test('after Delete, Archive or Junk the mail that moves up is shown at once, with its text, and marked read', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', Array.from({ length: 6 }, (_, i) => ({ subject: `Mail ${i}`, text: `Text of mail ${i}`, date: new Date(Date.UTC(2026, 11, 1, 12, 30 - i)) })))
  await app.reload()
  const row = (n: number) => app.locator('.message-row').filter({ hasText: `Mail ${n}` })
  await row(0).locator('.message-subject').click()
  await expect(app.locator('.message-content')).toContainText('Text of mail 0')

  for (const [key, next] of [['Delete', 1], ['a', 2], ['d', 3]] as const) {
    await app.keyboard.press(key)
    await expect(app.locator('.message-view .message-subject')).toHaveText(`Mail ${next}`)
    await expect(app.locator('.message-content')).toContainText(`Text of mail ${next}`)
    await expect(app.getByText('Loading…')).toHaveCount(0)
  }
  await expect.poll(async () => {
    const inbox = await mailbox.waitFor('INBOX', (m) => m)
    return inbox.filter((m) => m.flags.includes('\\Seen')).map((m) => m.subject).sort()
  }).toEqual(['Mail 3'])
})
