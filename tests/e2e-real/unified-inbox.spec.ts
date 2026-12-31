import { test, expect, Mailbox, uniqueUser, accountBody, smtpLog, TOKEN } from './fixtures'
import { row, openPreferences, contextAction, flagsOf, subjects } from './helpers-actions'
import { sendAndClose, waitSeeded } from './helpers-sending'

const H = { 'x-leoposta-token': TOKEN }

test('All Inboxes shows two accounts newest first and every row action acts on its own account', async ({ app, request, baseURL, user, mailbox }) => {
  const second = new Mailbox(uniqueUser('second'))
  await second.with(async () => {})
  await mailbox.seed('INBOX', [{ subject: 'Older of the first', text: 'one', date: new Date(Date.UTC(2026, 0, 1)) }])
  await second.seed('INBOX', [{ subject: 'Newer of the second', from: 'Erika Muster <erika@example.test>', text: 'two', date: new Date(Date.UTC(2026, 0, 2)) }])
  const added = await request.post(`${baseURL}/api/accounts`, { headers: H, data: accountBody(second.email) })
  expect(added.status(), await added.text()).toBe(200)
  await app.reload()

  await app.locator('.sidebar .folder-item', { hasText: 'All Inboxes' }).click()
  await expect(app.locator('.message-row .message-subject')).toHaveText(['Newer of the second', 'Older of the first'])
  await expect(app.getByRole('button', { name: 'Sort by date' })).toHaveCount(0)
  await expect(row(app, 'Newer of the second').locator('.account-mark')).toHaveAttribute('title', second.email)
  await expect(row(app, 'Older of the first').locator('.account-mark')).toHaveAttribute('title', user)

  await row(app, 'Newer of the second').locator('.message-subject').click()
  await expect(app.locator('.message-view')).toContainText('two')
  await second.waitFor('INBOX', (msgs) => msgs.some((m) => m.flags.includes('\\Seen')))
  expect(await flagsOf(mailbox, 'INBOX', 'Older of the first')).not.toContain('\\Seen')

  await contextAction(app, 'Older of the first', 'Star')
  await mailbox.waitFor('INBOX', (msgs) => msgs.some((m) => m.flags.includes('\\Flagged')))
  expect(await flagsOf(second, 'INBOX', 'Newer of the second')).not.toContain('\\Flagged')

  await contextAction(app, 'Newer of the second', 'Reply')
  await waitSeeded(app)
  await sendAndClose(app)
  const replies = () => smtpLog().filter((m) => m.raw.includes('Re: Newer of the second') && (m.from === user || m.from === second.email))
  await expect.poll(() => replies().map((m) => m.from)).toEqual([second.email])

  await mailbox.seed('INBOX', [{ subject: 'To be archived', text: 'three', date: new Date(Date.UTC(2025, 11, 31)) }])
  await app.locator('.sidebar .folder-item', { hasText: 'All Inboxes' }).click()
  await contextAction(app, 'To be archived', 'Archive')
  await mailbox.waitFor('Archive', (msgs) => msgs.some((m) => m.subject === 'To be archived'))
  await expect(row(app, 'To be archived')).toHaveCount(0)

  await contextAction(app, 'Newer of the second', 'Delete')
  await second.waitFor('Trash', (msgs) => msgs.some((m) => m.subject === 'Newer of the second'))
  await expect(row(app, 'Newer of the second')).toHaveCount(0)
  expect(await subjects(mailbox, 'INBOX')).toEqual(['Older of the first'])

  await openPreferences(app, 'Accounts')
  await app.getByRole('button', { name: `Edit ${second.email}` }).click()
  await app.locator('#acct-color').selectOption('pink')
  await app.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(app.locator('.settings-modal')).toHaveCount(0)
  const list: { email: string, color?: string }[] = await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()
  expect(list.find((a) => a.email === second.email)?.color).toBe('pink')
})

test.describe('reading conversations across accounts', () => {
  test.use({ prefs: { conversationView: true } })

  test('expanding an unread parent updates only its account row', async ({ app, request, baseURL, mailbox }) => {
    const second = new Mailbox(uniqueUser('second'))
    await mailbox.seed('INBOX', [{ subject: 'Unrelated', text: 'Other' }])
    await second.seed('INBOX', [
      { subject: 'Parent', text: 'Earlier', messageId: '<first@example.test>' },
      { subject: 'Answer', text: 'Later', inReplyTo: '<first@example.test>' }
    ])
    expect((await request.post(`${baseURL}/api/accounts`, { headers: H, data: accountBody(second.email) })).status()).toBe(200)
    await app.reload()
    await app.locator('.sidebar .folder-item', { hasText: 'All Inboxes' }).click()
    await row(app, 'Answer').locator('.message-subject').click()
    await expect(row(app, 'Parent').getByLabel('Unread')).toBeVisible()
    await app.getByTestId('conversation-item').getByRole('button', { expanded: false }).click()
    await expect(app.getByTestId('conversation-item')).toContainText('Earlier')
    await expect(row(app, 'Parent').getByLabel('Unread')).toHaveCount(0)
    await expect(row(app, 'Unrelated').getByLabel('Unread')).toBeVisible()
    expect(await flagsOf(second, 'INBOX', 'Parent')).toContain('\\Seen')
    expect(await flagsOf(mailbox, 'INBOX', 'Unrelated')).not.toContain('\\Seen')
  })
})

test('All Inboxes applies read and unread to both selected accounts with equal UIDs and keeps stars local', async ({ app, request, baseURL, mailbox }) => {
  const second = new Mailbox(uniqueUser('second'))
  await mailbox.seed('INBOX', [{ subject: 'Older message', text: 'First body', date: new Date('2026-01-01T12:00:00Z') }])
  await second.seed('INBOX', [{ subject: 'Newer message', text: 'Second body', date: new Date('2026-01-02T12:00:00Z') }])
  const added = await request.post(`${baseURL}/api/accounts`, { headers: H, data: accountBody(second.email) })
  expect(added.status(), await added.text()).toBe(200)
  await app.reload()
  await expect(app.locator('[data-search-input]')).toBeVisible()
  await expect(row(app, 'Older message')).toHaveJSProperty('draggable', true)
  await app.locator('.sidebar .folder-item', { hasText: 'All Inboxes' }).click()
  const older = row(app, 'Older message')
  const newer = row(app, 'Newer message')
  await expect(app.locator('.message-row .message-subject')).toHaveText(['Newer message', 'Older message'])
  await expect(older.locator('.account-mark')).toHaveAttribute('title', mailbox.email)
  await expect(newer.locator('.account-mark')).toHaveAttribute('title', second.email)
  await expect(older.getByRole('img', { name: `Account ${mailbox.email}` })).toHaveCSS('background-color', 'rgb(53, 132, 228)')
  await expect(newer.getByRole('img', { name: `Account ${second.email}` })).toHaveCSS('background-color', 'rgb(46, 158, 88)')
  await expect(app.locator('[data-search-input]')).toHaveCount(0)
  await expect(older).toHaveJSProperty('draggable', false)
  await expect(newer).toHaveJSProperty('draggable', false)

  const uid = (await mailbox.messages('INBOX'))[0]?.uid
  expect(uid).toBeGreaterThan(0)
  async function checkFlags(firstSeen: boolean, secondSeen: boolean, firstStarred: boolean) {
    for (const [box, subject, seen, starred] of [
      [mailbox, 'Older message', firstSeen, firstStarred],
      [second, 'Newer message', secondSeen, false]
    ] as const) {
      await expect.poll(async () => (await box.messages('INBOX')).map(message => ({
        uid: message.uid, subject: message.subject,
        seen: message.flags.includes('\\Seen'), starred: message.flags.includes('\\Flagged')
      }))).toEqual([{ uid, subject, seen, starred }])
    }
  }
  await checkFlags(false, false, false)
  await newer.locator('.message-subject').click({ modifiers: ['Control'] })
  await checkFlags(false, true, false)
  await older.locator('.message-subject').click({ modifiers: ['Control'] })
  await expect(app.locator('.message-row.selected .message-subject')).toHaveText(['Newer message', 'Older message'])
  await checkFlags(true, true, false)
  await newer.click({ button: 'right' })
  await app.locator('.context-menu').getByText('Mark as Unread (2)', { exact: true }).click()
  await checkFlags(false, false, false)
  await older.click({ button: 'right' })
  await app.locator('.context-menu').getByText('Mark as Read (2)', { exact: true }).click()
  await checkFlags(true, true, false)
  await newer.click({ button: 'right' })
  await app.locator('.context-menu').getByText('Mark as Unread (2)', { exact: true }).click()
  await checkFlags(false, false, false)
  await older.getByRole('button', { name: 'Star', exact: true }).click()
  await checkFlags(false, false, true)
  await newer.locator('.message-subject').click()
  await expect(app.locator('.message-view')).toContainText('Second body')
  await checkFlags(false, true, true)
})
