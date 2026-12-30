import { test, expect } from './fixtures'
import { openRow } from './helpers-actions'

test.use({ prefs: { conversationView: true } })

test('the whole conversation is shown, with the own reply from Sent, and each part can be read', async ({ app, mailbox, user }) => {
  const hour = 3_600_000
  const at = (n: number) => new Date(Date.now() - n * hour)
  await mailbox.createFolder('Sent')
  await mailbox.seed('INBOX', [
    { subject: 'Trip plan', from: 'Erika Muster <erika@example.test>', text: 'First proposal', messageId: '<trip-1@example.test>', date: at(3) },
    { subject: 'Re: Trip plan', from: 'Erika Muster <erika@example.test>', text: 'Latest answer', messageId: '<trip-3@example.test>', inReplyTo: '<trip-2@example.test>', references: '<trip-1@example.test> <trip-2@example.test>', date: at(1) },
    { subject: 'Trip plan', from: 'Max Muster <max@example.test>', text: 'Unrelated, same subject', messageId: '<else@example.test>', date: at(1.5), flags: ['\\Seen'] }
  ])
  await mailbox.seed('Sent', [
    { subject: 'Re: Trip plan', from: user, to: 'erika@example.test', text: 'My own reply', messageId: '<trip-2@example.test>', inReplyTo: '<trip-1@example.test>', references: '<trip-1@example.test>', date: at(2), flags: ['\\Seen'] }
  ])
  await app.reload()
  await openRow(app, 'Re: Trip plan')

  const view = app.locator('.message-view')
  const items = view.getByTestId('conversation-item')
  await expect(items).toHaveCount(2)
  await expect(items.nth(0)).toContainText('Erika Muster')
  await expect(items.nth(1)).toContainText('Sent')
  await expect(view).not.toContainText('First proposal')
  await expect(view).toContainText('Latest answer')

  await items.nth(1).getByRole('button', { expanded: false }).click()
  await expect(items.nth(1)).toContainText('My own reply')
  const first = async () => (await mailbox.messages('INBOX')).find((m) => m.source?.includes('<trip-1@example.test>'))
  await expect.poll(async () => (await first())?.flags).not.toContain('\\Seen')
  await items.nth(0).getByRole('button', { expanded: false }).click()
  await expect(items.nth(0)).toContainText('First proposal')
  await expect.poll(async () => (await first())?.flags).toContain('\\Seen')

  await items.nth(0).getByRole('button', { name: 'Reply', exact: true }).click()
  const compose = app.locator('.modal.compose')
  await expect(compose.locator('#compose-to')).toHaveValue('Erika Muster <erika@example.test>')
  await expect(compose.locator('#compose-subject')).toHaveValue('Re: Trip plan')
})

test('the reader warns about a chain of replies beyond the search limit', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', Array.from({ length: 4 }, (_, i) => ({
    subject: `Single link ${i}`, text: `Part ${i}`, messageId: `<part${i}@example.test>`,
    inReplyTo: i ? `<part${i - 1}@example.test>` : undefined,
    date: new Date(Date.UTC(2026, 0, i + 1))
  })))
  await app.reload()
  await openRow(app, 'Single link 0')
  await expect(app.getByTestId('conversation-item')).toHaveCount(2)
  await expect(app.locator('.message-view')).toContainText('Only part of it is shown.')
  expect(await mailbox.messages('INBOX')).toHaveLength(4)
})
