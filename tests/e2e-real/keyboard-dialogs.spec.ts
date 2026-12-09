import { test, expect } from './fixtures'
import { Dav } from './dav'
import type { Page } from '@playwright/test'

async function pressMailKeys(app: Page) {
  for (const key of ['d', 'a', 's', 'u', 'j', 'n']) await app.keyboard.press(key)
}

test('a dialog owns the keyboard: mail shortcuts do nothing behind it, and Escape closes it', async ({ app, user, mailbox }) => {
  const dav = new Dav(user)
  await dav.mkcalendar('personal', 'Personal')
  await dav.mkaddressbook('friends', 'Friends')
  await mailbox.seed('INBOX', [{ subject: 'Keep me', text: 'Still here' }, { subject: 'Other one', text: 'x' }])
  await app.reload()
  await app.locator('.message-row').filter({ hasText: 'Keep me' }).locator('.message-subject').click()
  await expect(app.locator('.message-view .message-subject')).toHaveText('Keep me')

  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  await app.locator('.cell').nth(10).click()
  const event = app.getByRole('dialog', { name: 'New event' })
  await expect(event).toBeVisible()
  await event.getByRole('heading', { name: 'New event' }).click()
  await pressMailKeys(app)
  await expect(app.getByRole('dialog', { name: 'Compose message' })).toHaveCount(0)
  await app.keyboard.press('Escape')
  await expect(event).toHaveCount(0)

  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await app.getByRole('button', { name: '+ New contact' }).click()
  const contact = app.getByRole('dialog', { name: 'New contact' })
  await expect(contact).toBeVisible()
  await contact.getByRole('heading', { name: 'New contact' }).click()
  await pressMailKeys(app)
  await app.keyboard.press('Escape')
  await expect(contact).toHaveCount(0)

  await app.locator('.sidebar').getByRole('button', { name: /Inbox/ }).click()
  const row = app.locator('.message-row').filter({ hasText: 'Keep me' })
  await expect(row).toBeVisible()
  const inbox = await mailbox.waitFor('INBOX', (m) => (m.length === 2 ? m : null))
  const kept = inbox.find((m) => m.subject === 'Keep me')!
  expect(kept.flags).not.toContain('\\Flagged')
  expect(kept.flags).not.toContain('\\Deleted')
  expect(kept.flags).toContain('\\Seen')
})
