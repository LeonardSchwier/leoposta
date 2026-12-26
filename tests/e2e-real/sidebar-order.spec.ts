import { test, expect } from './fixtures'

test('Scheduled sits in the Mailboxes list below Sent, opens its panel, and is not a drop target', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Drag me', text: 'x' }])
  await app.reload()
  const sections = await app.locator('.folder-list').evaluate((nav) => {
    const out: Record<string, string[]> = {}
    let current = ''
    for (const el of Array.from(nav.children)) {
      if (el.classList.contains('section-label')) { current = (el.textContent || '').trim().replace(/\s+/g, ' '); out[current] = []; continue }
      if (el.classList.contains('folder-item')) out[current].push((el.querySelector('.folder-name')?.textContent || '').trim())
    }
    return out
  })
  expect(sections['Apps']).toEqual(['Calendar', 'Contacts', 'Tasks'])
  expect(sections['Mailboxes']).toEqual(['Inbox', 'Sent', 'Scheduled', 'Drafts', 'Archive', 'Junk', 'Trash'])

  const scheduled = app.locator('.sidebar').getByRole('button', { name: /^Scheduled/ })
  const row = app.locator('.message-row').filter({ hasText: 'Drag me' })
  await row.dragTo(scheduled)
  await expect(row).toBeVisible()
  expect((await mailbox.waitFor('INBOX', (m) => m)).map((m) => m.subject)).toEqual(['Drag me'])

  await scheduled.click()
  await expect(app.getByRole('dialog', { name: /Scheduled/ })).toBeVisible()
})
