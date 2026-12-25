import { test, expect } from './fixtures'
import { openMessage } from './helpers-sending'

test('the sidebar marks one place: the mailbox in Mail, the app in Calendar and Contacts', async ({ app }) => {
  const active = app.locator('.sidebar .folder-item.active, .sidebar .folder-row.active')
  await app.locator('.sidebar').getByText('Drafts', { exact: true }).first().click()
  await expect(active).toHaveText(['Drafts'])
  await expect(app.locator('.folder-title')).toHaveText('Drafts')
  await app.locator('.sidebar').getByText('Calendar', { exact: true }).first().click()
  await expect(active).toHaveText(['Calendar'])
  await app.locator('.sidebar').getByText('Contacts', { exact: true }).first().click()
  await expect(active).toHaveText(['Contacts'])
  await app.locator('.sidebar').getByText('Inbox', { exact: true }).first().click()
  await expect(active).toHaveText(['Inbox'])
  await expect(app.locator('.folder-title')).toHaveText('Inbox')
})

test('the open mail stays behind the reply window and is still there after closing it', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Stay visible', text: 'Read me while you answer.' }])
  await app.reload()
  await openMessage(app, 'Stay visible')
  await app.locator('.message-view').getByRole('button', { name: 'Reply', exact: true }).click()
  await expect(app.locator('.modal.compose')).toBeVisible()
  await expect(app.locator('.message-view .message-subject')).toHaveText('Stay visible')
  await expect(app.getByTestId('main-title')).toHaveText('Inbox')
  await app.keyboard.press('j')
  await app.keyboard.press('Delete')
  await expect(app.locator('#compose-body')).toHaveValue(/^j\nOn /)
  await app.locator('.modal.compose .close-btn').click()
  await app.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click()
  await expect(app.locator('.modal.compose')).toHaveCount(0)
  await expect(app.locator('.message-view .message-subject')).toHaveText('Stay visible')
  expect((await mailbox.messages('INBOX')).map((m) => m.subject)).toEqual(['Stay visible'])
})

test('attachments, compose and the command palette draw the symbolic icon set, no emoji', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{
    subject: 'With files', text: 'See attached.',
    attachments: [
      { filename: 'report.pdf', content: Buffer.from('%PDF-1.4'), contentType: 'application/pdf' },
      { filename: 'data.bin', content: Buffer.from([1, 2, 3]), contentType: 'application/octet-stream' }
    ]
  }])
  await app.reload()
  await openMessage(app, 'With files')
  const items = app.locator('.attachment-item')
  await expect(items).toHaveCount(2)
  await expect(items.nth(0).locator('.att-icon .icon')).toHaveAttribute('data-icon', 'file-document')
  await expect(items.nth(1).locator('.att-icon .icon')).toHaveAttribute('data-icon', 'attachment')
  await expect(items.nth(0).getByRole('button', { name: 'Download report.pdf' }).locator('.icon')).toHaveAttribute('data-icon', 'download')
  const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]/u
  await expect(app.locator('.attachments')).not.toContainText(emoji, { useInnerText: true })

  await app.keyboard.press('Control+k')
  const palette = app.locator('.palette-list')
  await expect(palette.locator('.palette-item').first().locator('.icon')).toHaveAttribute('data-icon', 'compose')
  await expect(palette).not.toContainText(emoji, { useInnerText: true })
  await app.keyboard.press('Escape')

  await app.locator('.sidebar .compose-btn').click()
  const compose = app.locator('.modal.compose')
  await expect(compose.getByRole('button', { name: 'Attach file' }).locator('.icon')).toHaveAttribute('data-icon', 'attachment')
  await expect(compose.getByRole('button', { name: 'Schedule send' }).locator('.icon')).toHaveAttribute('data-icon', 'schedule')
  await expect(compose).not.toContainText(emoji, { useInnerText: true })
})

test('a mail with embedded data shows its text only, not the source of script, style or title', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{
    subject: 'Order confirmed',
    html: '<html><head><title>Order page</title><style>p{color:#333}</style></head><body><p>Thank you for your order.</p>' +
      '<script type="application/ld+json">{"@context":"http://schema.org","@type":"Order"}</script></body></html>'
  }])
  await app.reload()
  await openMessage(app, 'Order confirmed')
  const body = app.locator('.message-view .html-body')
  await expect(body).toContainText('Thank you for your order.')
  await expect(body).not.toContainText(/schema\.org|Order page|color:/)
  await app.getByRole('button', { name: 'Show Original Formatting' }).click()
  await expect(body).toContainText('Thank you for your order.')
  await expect(body).not.toContainText(/schema\.org|Order page|color:/)
})

test('Ctrl+N does not open a compose window underneath an open attachment preview', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{
    subject: 'Notes inside', text: 'See the notes.',
    attachments: [{ filename: 'notes.txt', content: 'line one\n', contentType: 'text/plain' }]
  }])
  await app.reload()
  await openMessage(app, 'Notes inside')
  await app.locator('.attachment-item .att-main').click()
  const preview = app.getByRole('dialog', { name: 'Preview notes.txt' })
  await expect(preview).toContainText('line one')
  await app.keyboard.press('Control+n')
  await expect(preview).toBeVisible()
  await expect(app.locator('.modal.compose')).toHaveCount(0)
  await app.keyboard.press('Escape')
  await expect(preview).toHaveCount(0)
  await app.keyboard.press('Control+n')
  await expect(app.locator('.modal.compose')).toBeVisible()
})
