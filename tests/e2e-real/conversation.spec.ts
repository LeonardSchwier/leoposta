import { test, expect } from './fixtures'
import { flagsOf, openPreferences, openRow } from './helpers-actions'
import { settled } from './settled'

test.describe('conversation preference', () => {
  test.use({ prefs: {} })

  test('conversation view stays off until enabled in General and remains on after reload', async ({ app, mailbox }) => {
    const parent = 'Garden plan'
    const reply = 'Re: Garden plan'
    const id = '<garden-1@example.test>'
    await mailbox.seed('INBOX', [
      { subject: parent, text: 'First proposal', messageId: id, date: new Date(Date.UTC(2026, 0, 1)) },
      { subject: reply, text: 'Second answer', messageId: '<garden-2@example.test>', inReplyTo: id, references: id, date: new Date(Date.UTC(2026, 0, 2)) }
    ])
    const originals = (await mailbox.messages('INBOX')).map(({ uid, source }) => ({ uid, source }))
    expect(originals).toHaveLength(2)
    await app.reload()
    let lookups = 0
    app.on('request', (request) => {
      if (/^\/api\/message\/\d+\/thread$/.test(new URL(request.url()).pathname)) lookups++
    })
    await openRow(app, reply)
    const view = app.locator('.message-view')
    const related = view.getByTestId('conversation-item')
    await expect(view).toContainText('Second answer')
    await expect.poll(() => flagsOf(mailbox, 'INBOX', reply)).toContain('\\Seen')
    await settled(app)
    await expect(related).toHaveCount(0)
    expect(lookups).toBe(0)
    expect(await flagsOf(mailbox, 'INBOX', parent)).not.toContain('\\Seen')

    await openPreferences(app, 'General')
    const option = app.getByRole('checkbox', { name: 'Conversation view', exact: true })
    await expect(option).not.toBeChecked()
    const saved = app.waitForResponse((response) =>
      response.request().method() === 'PUT' && new URL(response.url()).pathname === '/api/preferences' &&
      response.request().postDataJSON()?.conversationView === true)
    await option.check()
    const result = await saved
    expect(result.ok()).toBe(true)
    expect((await result.json()).conversationView).toBe(true)
    await app.getByRole('button', { name: 'Close preferences' }).click()
    await expect(related).toHaveCount(1)
    expect(lookups).toBeGreaterThan(0)
    await app.reload()
    await openRow(app, reply)
    await expect(related).toHaveCount(1)
    await expect(view).not.toContainText('First proposal')
    expect(await flagsOf(mailbox, 'INBOX', parent)).not.toContain('\\Seen')
    await related.getByRole('button', { expanded: false }).click()
    await expect(related).toContainText('First proposal')
    await expect.poll(() => flagsOf(mailbox, 'INBOX', parent)).toContain('\\Seen')
    expect((await mailbox.messages('INBOX')).map(({ uid, source }) => ({ uid, source }))).toEqual(originals)
  })
})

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
