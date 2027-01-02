import { test, expect, mbox, TOKEN } from './fixtures'
import { badge, contextAction, flagsOf, openMailbox, openRow, row, subjects, toast, openPreferences, moreMenu } from './helpers-actions'
import { settled } from './settled'

const SEEN = '\\Seen'
const FLAGGED = '\\Flagged'

test.describe('flags', () => {
  test('the row star acts on that row, not on the open message', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'Open me' }, { subject: 'Star me' }])
    await app.reload()
    await openRow(app, 'Open me')
    await row(app, 'Star me').getByRole('button', { name: 'Star' }).click()
    await expect(row(app, 'Star me').getByRole('button', { name: 'Unstar' })).toBeVisible()
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Star me')).toContain(FLAGGED)
    expect(await flagsOf(mailbox, 'INBOX', 'Open me')).not.toContain(FLAGGED)
    await row(app, 'Star me').getByRole('button', { name: 'Unstar' }).click()
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Star me')).not.toContain(FLAGGED)
    await expect(row(app, 'Star me').getByRole('button', { name: 'Star' })).toBeVisible()
  })

  test('context menu: mark read / unread and star act on the right-clicked row; the unread badge follows', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'Alpha' }, { subject: 'Beta' }, { subject: 'Gamma', flags: [SEEN] }])
    await app.reload()
    await expect(badge(app, 'Inbox')).toHaveText('2')
    await openRow(app, 'Gamma')

    await contextAction(app, 'Alpha', 'Mark as Read')
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Alpha')).toContain(SEEN)
    await expect(row(app, 'Alpha')).not.toHaveClass(/unread/)
    await expect(badge(app, 'Inbox')).toHaveText('1')

    await contextAction(app, 'Gamma', 'Mark as Unread')
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Gamma')).not.toContain(SEEN)
    await expect(row(app, 'Gamma')).toHaveClass(/unread/)
    await expect(badge(app, 'Inbox')).toHaveText('2')

    await contextAction(app, 'Beta', 'Star')
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Beta')).toContain(FLAGGED)
    await contextAction(app, 'Beta', 'Unstar')
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Beta')).not.toContain(FLAGGED)
    expect(await flagsOf(mailbox, 'INBOX', 'Gamma')).not.toContain(FLAGGED)
  })

  test('opening a message marks it read on the server and lowers the badge; the More menu marks it unread again', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'Read me', text: 'body text' }, { subject: 'Other' }])
    await app.reload()
    await expect(badge(app, 'Inbox')).toHaveText('2')
    await openRow(app, 'Read me')
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Read me')).toContain(SEEN)
    await expect(badge(app, 'Inbox')).toHaveText('1')
    await moreMenu(app, /^Mark as Unread/)
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Read me')).not.toContain(SEEN)
    await expect(badge(app, 'Inbox')).toHaveText('2')
    await app.locator('.message-view').getByRole('button', { name: 'More' }).click()
    await expect(app.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: /^Mark as Read/ })).toBeVisible()
    await app.keyboard.press('Escape')
  })

  test('keyboard: s stars, u toggles read, on the open message', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'Keys' }])
    await app.reload()
    await openRow(app, 'Keys')
    await app.locator('.message-view .message-subject').click()
    await app.keyboard.press('s')
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Keys')).toContain(FLAGGED)
    await expect(app.locator('.message-view').getByRole('button', { name: 'Unstar' })).toBeVisible()
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Keys')).toContain(SEEN)
    await app.keyboard.press('u')
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Keys')).not.toContain(SEEN)
    await app.keyboard.press('s')
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Keys')).not.toContain(FLAGGED)
  })

  for (const key of ['s', 'u']) {
    test(`a delayed body response respects the ${key} shortcut pressed while opening unread mail`, async ({ mailbox, app }) => {
      const subject = 'Delayed body ' + key
      await mailbox.seed('INBOX', [{ subject, text: 'Confirmed delayed content' }])
      await app.reload()
      let resume!: () => void
      const hold = new Promise<void>(resolve => { resume = resolve })
      let pending = false
      await app.route(/\/api\/message\/\d+\?folder=INBOX(&|$)/, async route => {
        const response = await route.fetch()
        pending = true
        await hold
        await route.fulfill({ response })
      }, { times: 1 })
      const item = row(app, subject)
      try {
        await expect(item).toHaveClass(/unread/)
        await openRow(app, subject)
        await expect.poll(() => pending).toBe(true)
        await expect.poll(() => flagsOf(mailbox, 'INBOX', subject)).toContain(SEEN)
        await app.locator('.message-view .message-subject').click()
        await app.keyboard.press(key)
        if (key === 's') await expect.poll(() => flagsOf(mailbox, 'INBOX', subject)).toContain(FLAGGED)
      } finally {
        resume()
      }
      await expect(app.locator('.message-view')).toContainText('Confirmed delayed content')
      if (key === 's') {
        await expect(item.getByRole('button', { name: 'Unstar' })).toBeVisible()
        await expect(item).not.toHaveClass(/unread/)
        expect(await flagsOf(mailbox, 'INBOX', subject)).toEqual(expect.arrayContaining([FLAGGED, SEEN]))
      } else {
        await expect.poll(() => flagsOf(mailbox, 'INBOX', subject)).not.toContain(SEEN)
        await expect(item).toHaveClass(/unread/)
        await expect(badge(app, 'Inbox')).toHaveText('1')
      }
    })
  }

  test('a starred message seeded on the server shows as starred', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'Pre-starred', flags: [FLAGGED, SEEN] }])
    await app.reload()
    await expect(row(app, 'Pre-starred').getByRole('button', { name: 'Unstar' })).toBeVisible()
  })
})

test.describe('moves', () => {
  test('toolbar Archive moves to the \\Archive mailbox, opens the next message and shows a toast', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'Archive me' }, { subject: 'Stay' }])
    await app.reload()
    await openRow(app, 'Archive me')
    await app.locator('.message-view').getByRole('button', { name: 'Archive' }).click()
    await expect(row(app, 'Archive me')).toHaveCount(0)
    await expect(app.locator('.message-view .message-subject')).toHaveText('Stay')
    await expect(toast(app)).toContainText('Archived')
    await mailbox.waitFor('Archive', (m) => m.some((x) => x.subject === 'Archive me'))
    expect(await subjects(mailbox, 'INBOX')).toEqual(['Stay'])
    await openMailbox(app, 'Archive')
    await expect(row(app, 'Archive me')).toBeVisible()
    await openRow(app, 'Archive me')
    await expect(app.locator('.message-view').getByRole('button', { name: 'Archive' })).toHaveCount(0)
  })

  test('keyboard a archives and d deletes the open message', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'Key archive' }, { subject: 'Key delete' }])
    await app.reload()
    await openRow(app, 'Key archive')
    await app.keyboard.press('a')
    await mailbox.waitFor('Archive', (m) => m.some((x) => x.subject === 'Key archive'))
    await openRow(app, 'Key delete')
    await app.keyboard.press('d')
    await mailbox.waitFor('Trash', (m) => m.some((x) => x.subject === 'Key delete'))
    await expect(app.locator('.empty-state')).toBeVisible()
  })

  test('context-menu Archive / Delete act on the right-clicked row, not the open message', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'Opened' }, { subject: 'Row archive' }, { subject: 'Row delete' }])
    await app.reload()
    await openRow(app, 'Opened')
    await contextAction(app, 'Row archive', 'Archive')
    await mailbox.waitFor('Archive', (m) => m.some((x) => x.subject === 'Row archive'))
    await contextAction(app, 'Row delete', 'Delete')
    await mailbox.waitFor('Trash', (m) => m.some((x) => x.subject === 'Row delete'))
    expect(await subjects(mailbox, 'INBOX')).toEqual(['Opened'])
    await expect(app.locator('.message-view .message-subject')).toHaveText('Opened')
  })

  test('Delete moves to Trash; Delete inside Trash removes it for good', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'Doomed' }])
    await app.reload()
    await openRow(app, 'Doomed')
    await app.locator('.message-view').getByRole('button', { name: 'Delete' }).click()
    await expect(toast(app)).toContainText('Moved to Trash')
    await mailbox.waitFor('Trash', (m) => m.some((x) => x.subject === 'Doomed'))
    await expect(app.locator('.empty-state')).toContainText('No Messages')

    await openMailbox(app, 'Trash')
    await contextAction(app, 'Doomed', 'Delete Permanently')
    await expect(toast(app)).toContainText('Deleted permanently')
    await mailbox.waitFor('Trash', (m) => m.length === 0)
    await expect(app.locator('.empty-state')).toBeVisible()
    for (const f of ['INBOX', 'Archive', 'Junk']) expect(await subjects(mailbox, f)).toEqual([])
  })

  test('Mark as Junk moves to \\Junk; Not Junk in Junk moves back to the Inbox', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'Buy now' }])
    await app.reload()
    await contextAction(app, 'Buy now', 'Mark as Junk')
    await expect(toast(app)).toContainText('Marked as junk')
    await mailbox.waitFor('Junk', (m) => m.some((x) => x.subject === 'Buy now'))
    await openMailbox(app, 'Junk')
    await expect(row(app, 'Buy now')).toBeVisible()
    await openRow(app, 'Buy now')
    await app.locator('.message-view').getByRole('button', { name: 'Not junk' }).click()
    await mailbox.waitFor('INBOX', (m) => m.some((x) => x.subject === 'Buy now'))
    expect(await subjects(mailbox, 'Junk')).toEqual([])
  })

  test('Move to… a nested folder via context menu, toolbar and keyboard', async ({ mailbox, app }) => {
    await mailbox.createFolder('Projects/2026')
    await mailbox.createFolder('Clients')
    await mailbox.seed('INBOX', [{ subject: 'Via menu' }, { subject: 'Via toolbar' }, { subject: 'Via key' }])
    await app.reload()

    await contextAction(app, 'Via menu', 'Move to…')
    const picker = app.getByRole('dialog', { name: 'Move to folder' })
    await expect(picker).toBeVisible()
    await expect(picker.getByRole('button', { name: 'Inbox', exact: true })).toHaveCount(0)
    await picker.getByRole('button', { name: '2026', exact: true }).click()
    await expect(picker).toHaveCount(0)
    await expect(toast(app)).toContainText('Moved to 2026')
    await mailbox.waitFor('Projects/2026', (m) => m.some((x) => x.subject === 'Via menu'))

    await openRow(app, 'Via toolbar')
    await moreMenu(app, /^Move to…/)
    await picker.getByRole('textbox', { name: 'Filter folders' }).fill('clie')
    await picker.getByRole('textbox', { name: 'Filter folders' }).press('Enter')
    await mailbox.waitFor('Clients', (m) => m.some((x) => x.subject === 'Via toolbar'))

    await openRow(app, 'Via key')
    await app.keyboard.press('v')
    await expect(picker).toBeVisible()
    await picker.getByRole('button', { name: 'Projects', exact: true }).click()
    await mailbox.waitFor('Projects', (m) => m.some((x) => x.subject === 'Via key'))

    expect(await subjects(mailbox, 'INBOX')).toEqual([])
    await mailbox.seed('INBOX', [{ subject: 'Not moved' }])
    await openMailbox(app, 'Inbox')
    await contextAction(app, 'Not moved', 'Move to…')
    await app.keyboard.press('Escape')
    await expect(picker).toHaveCount(0)
    expect(await subjects(mailbox, 'INBOX')).toEqual(['Not moved'])
  })

  test('unread counts of other folders update when unread mail is moved there', async ({ mailbox, app }) => {
    await mailbox.createFolder('Later')
    await mailbox.seed('INBOX', [{ subject: 'Unread one' }, { subject: 'Unread two' }])
    await app.reload()
    await expect(badge(app, 'Inbox')).toHaveText('2')
    await contextAction(app, 'Unread one', 'Move to…')
    await app.getByRole('dialog', { name: 'Move to folder' }).getByRole('button', { name: 'Later', exact: true }).click()
    await expect(badge(app, 'Inbox')).toHaveText('1')
    await expect(app.locator('.folder-tree .folder-open', { hasText: 'Later' }).locator('.badge')).toHaveText('1')
    await contextAction(app, 'Unread two', 'Mark as Junk')
    await expect(badge(app, 'Inbox')).toHaveCount(0)
    await expect(badge(app, 'Junk')).toHaveText('1')
  })

  test('Delete walks the list, but a double click or a held key deletes one message only', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'Click storm' }, { subject: 'Walk one' }, { subject: 'Walk two' }, { subject: 'Bystander' }])
    await app.reload()
    await openRow(app, 'Click storm')
    const shown = app.locator('.message-view .message-subject')
    const trash = (n: number) => mailbox.waitFor('Trash', (m) => m.length >= n)

    await app.locator('.message-view').getByRole('button', { name: 'Delete' }).dblclick()
    await trash(1)
    await expect(row(app, 'Click storm')).toHaveCount(0)
    const second = (await shown.textContent())!.trim()
    expect(['Walk one', 'Walk two', 'Bystander']).toContain(second)

    await app.keyboard.down('d')
    await app.keyboard.down('d')
    await app.keyboard.down('d')
    await app.keyboard.up('d')
    await trash(2)
    await expect(row(app, second)).toHaveCount(0)
    const third = (await shown.textContent())!.trim()

    await app.keyboard.press('d')
    await trash(3)
    await expect(row(app, third)).toHaveCount(0)
    await expect.poll(() => subjects(mailbox, 'Trash')).toEqual(['Click storm', second, third].sort())
    const [left] = await subjects(mailbox, 'INBOX')
    expect(await subjects(mailbox, 'INBOX')).toHaveLength(1)
    await expect(shown).toHaveText(left)

    for (let i = 0; i < 5; i++) await row(app, left).locator('.star-btn').click()
    await settled(app)
    const starred = (await flagsOf(mailbox, 'INBOX', left)).includes(FLAGGED)
    await expect(row(app, left).getByRole('button', { name: starred ? 'Unstar' : 'Star' })).toBeVisible()
  })
})

test.describe('message deleted by another client', () => {
  test.use({ allowApiErrors: [[/-> 404 \{"error":"message_not_found"\}/, /status of 404 \(Not Found\)/], { scope: 'test' }] })

  test('acting on it drops it with a notice; opening it does too', async ({ mailbox, app }) => {
    await app.evaluate(() => localStorage.setItem('leoposta:refreshInterval', 'off'))
    await mailbox.seed('INBOX', [{ subject: 'Ghost one' }, { subject: 'Ghost two' }, { subject: 'Alive' }])
    await app.reload()
    await expect(row(app, 'Ghost two')).toBeVisible()
    await mailbox.with(async (c) => {
      const lock = await c.getMailboxLock('INBOX')
      try {
        const ghosts: number[] = []
        for await (const m of c.fetch('1:*', { uid: true, envelope: true })) {
          if (m.envelope?.subject?.startsWith('Ghost')) ghosts.push(m.uid)
        }
        expect(ghosts).toHaveLength(2)
        expect(await c.messageDelete(ghosts.join(','), { uid: true })).toBe(true)
      } finally { lock.release() }
    })
    await contextAction(app, 'Ghost one', 'Archive')
    await expect(toast(app)).toContainText('no longer exists')
    await expect(row(app, 'Ghost one')).toHaveCount(0)
    expect(await subjects(mailbox, 'Archive')).toEqual([])

    await row(app, 'Ghost two').locator('.message-subject').click()
    await expect(row(app, 'Ghost two')).toHaveCount(0)
    await expect(app.locator('.message-view')).toHaveCount(0)
    await openRow(app, 'Alive')
    await contextAction(app, 'Alive', 'Star')
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Alive')).toContain(FLAGGED)
  })
})

test.describe('rules', () => {
  test.beforeEach(async ({ request, baseURL }) => {
    const res = await request.put(`${baseURL}/api/rules`, { headers: { 'x-leoposta-token': TOKEN }, data: { rules: [] } })
    expect(res.status()).toBe(200)
  })

  test('a rule "from contains X → move to folder" moves new matching mail on the server and persists', async ({ mailbox, app }) => {
    await mailbox.createFolder('Receipts')
    await mailbox.seed('INBOX', [{ subject: 'Old acme mail', from: 'Acme <billing@acme.test>' }])
    await app.reload()
    await expect(row(app, 'Old acme mail')).toBeVisible()

    await openPreferences(app)
    await app.getByRole('tab', { name: 'Rules', exact: true }).click()
    await app.getByRole('button', { name: '+ Add rule' }).click()
    const card = app.locator('.rule-card').last()
    await card.getByLabel('Condition field').selectOption('from')
    await card.getByLabel('Condition operator').selectOption('contains')
    await card.getByLabel('Condition value').fill('acme.test')
    await card.getByLabel('Rule action').selectOption('move')
    await card.getByLabel('Move to folder').selectOption(mbox('Receipts'))
    await app.getByRole('button', { name: 'Save rules' }).click()
    await expect(app.getByText('Saved 1 rule')).toBeVisible()

    await app.reload()
    await openPreferences(app)
    await app.getByRole('tab', { name: 'Rules', exact: true }).click()
    await expect(app.locator('.rule-card').last().getByLabel('Condition value')).toHaveValue('acme.test')
    await expect(app.locator('.rule-card').last().getByLabel('Move to folder')).toHaveValue(mbox('Receipts'))
    await app.getByRole('button', { name: 'Close preferences' }).click()
    await app.reload()

    await mailbox.seed('INBOX', [
      { subject: 'Invoice 42', from: 'Acme <billing@acme.test>' },
      { subject: 'Hello friend', from: 'Friend <friend@example.test>' }
    ])
    await openMailbox(app, 'Inbox')
    await mailbox.waitFor('Receipts', (m) => m.some((x) => x.subject === 'Invoice 42'))
    expect(await subjects(mailbox, 'INBOX')).toEqual(['Hello friend', 'Old acme mail'])
    await expect(row(app, 'Hello friend')).toBeVisible()
    await expect(row(app, 'Invoice 42')).toHaveCount(0)
    await openMailbox(app, 'Inbox')
    expect(await subjects(mailbox, 'INBOX')).toContain('Old acme mail')
  })

  test('a rule "subject contains X → flag" stars new mail on the server', async ({ mailbox, app }) => {
    await openPreferences(app)
    await app.getByRole('tab', { name: 'Rules', exact: true }).click()
    await app.getByRole('button', { name: '+ Add rule' }).click()
    const card = app.locator('.rule-card').last()
    await card.getByLabel('Condition field').selectOption('subject')
    await card.getByLabel('Condition value').fill('urgent')
    await card.getByLabel('Rule action').selectOption('flag')
    await app.getByRole('button', { name: 'Save rules' }).click()
    await expect(app.getByText('Saved 1 rule')).toBeVisible()
    await app.getByRole('button', { name: 'Close preferences' }).click()
    await app.reload()

    await mailbox.seed('INBOX', [{ subject: 'URGENT: server down' }, { subject: 'Lunch?' }])
    await openMailbox(app, 'Inbox')
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'URGENT: server down')).toContain(FLAGGED)
    await app.reload()
    await expect(row(app, 'URGENT: server down').getByRole('button', { name: 'Unstar' })).toBeVisible()
    expect(await flagsOf(mailbox, 'INBOX', 'Lunch?')).not.toContain(FLAGGED)
  })
})

test.describe('actions stay with what the user sees', () => {
  test('mail keys do nothing while the Calendar is shown', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'Hidden' }])
    await app.reload()
    await openRow(app, 'Hidden')
    await app.locator('.sidebar .folder-item').filter({ has: app.locator('.folder-name', { hasText: /^Calendar$/ }) }).click()
    await expect(app.getByTestId('main-title')).toHaveText('Calendar')
    for (const key of ['d', 'Delete', 'a', 's', 'u']) await app.keyboard.press(key)
    await settled(app)
    expect(await subjects(mailbox, 'INBOX')).toEqual(['Hidden'])
    expect(await flagsOf(mailbox, 'INBOX', 'Hidden')).not.toContain(FLAGGED)
  })

  test('Enter on a focused folder button in the picker moves there, not to the first folder', async ({ mailbox, app }) => {
    await mailbox.createFolder('Alpha')
    await mailbox.createFolder('Zulu')
    await mailbox.seed('INBOX', [{ subject: 'Pick me' }])
    await app.reload()
    await openRow(app, 'Pick me')
    await app.keyboard.press('v')
    await app.getByRole('dialog', { name: 'Move to folder' }).getByRole('button', { name: 'Zulu', exact: true }).press('Enter')
    await mailbox.waitFor('Zulu', (m) => m.some((x) => x.subject === 'Pick me'))
    expect(await subjects(mailbox, 'Alpha')).toEqual([])
  })

  test('the context menu acts on the whole selection', async ({ mailbox, app }) => {
    await mailbox.createFolder('Clients')
    await mailbox.seed('INBOX', [{ subject: 'Pair one' }, { subject: 'Pair two' }, { subject: 'Single' }])
    await app.reload()
    await openRow(app, 'Pair one')
    await row(app, 'Pair two').locator('.message-subject').click({ modifiers: ['Control'] })
    await contextAction(app, 'Pair one', 'Star \\(2\\)')
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Pair two')).toContain(FLAGGED)
    await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Pair one')).toContain(FLAGGED)
    expect(await flagsOf(mailbox, 'INBOX', 'Single')).not.toContain(FLAGGED)
    await contextAction(app, 'Pair one', 'Move to… \\(2\\)')
    await app.getByRole('dialog', { name: 'Move to folder' }).getByRole('button', { name: 'Clients', exact: true }).click()
    await mailbox.waitFor('Clients', (m) => m.length === 2)
    expect(await subjects(mailbox, 'INBOX')).toEqual(['Single'])
  })

  test('a right-click leaves the open message; the header counts the folder’s unread mail', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'Stays open', text: 'open text' }, { subject: 'Only pointed at' }])
    await app.reload()
    await openRow(app, 'Stays open')
    await expect(app.locator('.main')).toContainText('1 unread')
    await row(app, 'Only pointed at').click({ button: 'right' })
    await expect(app.getByRole('menu')).toBeVisible()
    await app.keyboard.press('Escape')
    await expect(app.locator('.message-view .message-subject')).toHaveText('Stays open')
    expect(await flagsOf(mailbox, 'INBOX', 'Only pointed at')).not.toContain(SEEN)
  })
})
