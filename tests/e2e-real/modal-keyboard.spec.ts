import { test, expect } from './fixtures'
import { withAttachments } from '../../server/fixtures/pgpMail.js'
import { squarePdf } from '../../server/fixtures/pdf.js'
import { openCompose } from './helpers-sending'
import type { Page } from '@playwright/test'

type MB = { with: <T>(fn: (c: import('imapflow').ImapFlow) => Promise<T>) => Promise<T> }

async function appendRaw(mailbox: MB, raw: Buffer) {
  await mailbox.with(async (c) => { await c.append('INBOX', raw, [], new Date()) })
}

const preview = (app: Page) => app.getByRole('dialog', { name: 'Preview square.pdf' })

test('the preview dialog closes on Escape and on a backdrop click, and never on a click inside it', async ({ app, mailbox, user }) => {
  await appendRaw(mailbox, await withAttachments({
    from: 'Max Muster <max@example.test>', to: user, subject: 'Has a PDF', text: 'Ein PDF.',
    attachments: [{ filename: 'square.pdf', content: squarePdf(), contentType: 'application/pdf' }]
  }))
  await app.reload()
  const open = async () => {
    await app.locator('.message-row').filter({ hasText: 'Has a PDF' }).locator('.message-subject').click()
    await app.locator('.attachment-item', { hasText: 'square.pdf' }).locator('.att-main').click()
    await expect(preview(app)).toBeVisible()
  }

  await open()
  await preview(app).locator('.preview-title').click()
  await expect(preview(app)).toBeVisible()
  await app.keyboard.press('Escape')
  await expect(preview(app)).toHaveCount(0)
  await expect(app.locator('.message-view .message-subject')).toHaveText('Has a PDF')

  await open()
  await app.locator('.preview-backdrop').click({ position: { x: 4, y: 4 } })
  await expect(preview(app)).toHaveCount(0)
})

test('the compose dialog is the dialog: it has the role, Escape closes it, and so does a click beside it', async ({ app }) => {
  await openCompose(app)
  const compose = app.getByRole('dialog', { name: 'Compose message' })
  await expect(compose).toBeVisible()
  await expect(compose).toHaveClass(/compose/)
  await app.keyboard.press('Escape')
  await expect(compose).toHaveCount(0)

  await openCompose(app)
  await expect(compose).toBeVisible()
  await compose.locator('.compose-title').click()
  await expect(compose).toBeVisible()
  await app.locator('.modal-back').click({ position: { x: 2, y: 2 } })
  await expect(compose).toHaveCount(0)
})
