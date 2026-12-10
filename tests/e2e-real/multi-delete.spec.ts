import { test, expect } from './fixtures'

test('deleting several selected mails never asks the server for the text of a mail that is being deleted, and the one that moves up is shown', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', Array.from({ length: 10 }, (_, i) => ({ subject: `Mail ${String(i).padStart(2, '0')}`, text: `Text of mail ${i}`, date: new Date(Date.UTC(2026, 11, 1, 12, 40 - i)) })))
  const inbox = await mailbox.waitFor('INBOX', (m) => (m.length === 10 ? m : null))
  const uid = (n: number) => String(inbox.find((m) => m.subject === `Mail ${String(n).padStart(2, '0')}`)!.uid)
  const doomed = [4, 5, 6, 7].map(uid)
  const asked: string[] = []
  app.on('request', (r) => { const m = /\/api\/message\/(\d+)\?/.exec(r.url()); if (m && r.method() === 'GET') asked.push(m[1]) })
  await app.reload()
  const row = (n: number) => app.locator('.message-row').filter({ hasText: `Mail ${String(n).padStart(2, '0')}` })
  await expect(row(0)).toBeVisible()
  await row(7).locator('.message-subject').click()
  await row(4).locator('.message-subject').click({ modifiers: ['Shift'] })
  await expect(row(4)).toHaveAttribute('aria-selected', 'true')
  asked.length = 0

  await app.keyboard.press('d')
  await expect(app.locator('.message-view .message-subject')).toHaveText('Mail 08')
  await expect(app.locator('.message-content')).toContainText('Text of mail 8')
  await expect(app.getByText('Loading…')).toHaveCount(0)
  await expect.poll(async () => (await mailbox.waitFor('INBOX', (m) => m)).length).toBe(6)
  expect(asked.filter((id) => doomed.includes(id)), 'text requested for a mail that is being deleted').toEqual([])
  await expect(app.getByText('That message no longer exists')).toHaveCount(0)
})
