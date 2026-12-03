// Encrypted attachments against the real stack
// (docs/design/pgp-encrypted-attachments.md): a mail that only wraps an
// encrypted.asc opens decrypted; an encrypted .asc / .gpg file opens decrypted
// in the preview with the account's key: unlock in the preview (wrong
// passphrase first), the preview's Download saves the plaintext, the list's ⬇
// still saves the original, and the mail on the IMAP server is unchanged; a
// file for another key or an account without a key is explained; an
// encrypted.asc next to a real text decrypts on click with its signature
// status and its own attachments. PDFs are
// drawn by PDF.js (the CSP allows no frames): the canvas must show the page.
import { test, expect, TOKEN } from './fixtures'
import { makeKey, encryptFile, withAttachments, encryptedAscWrapper } from '../../server/fixtures/pgpMail.js'
import { squarePdf } from '../../server/fixtures/pdf.js'
import { simpleParser } from 'mailparser'
import fs from 'node:fs'
import type { APIRequestContext, Page, Download } from '@playwright/test'

const H = { 'x-leoposta-token': TOKEN }
const PASS = 'Datei-Passphrase ✓'
const PDF = squarePdf()
const NOTE = 'Geheime Notiz — ünïcode ✓'

type MB = { with: <T>(fn: (c: import('imapflow').ImapFlow) => Promise<T>) => Promise<T> }

async function resetPgp(request: APIRequestContext, baseURL: string) {
  await request.delete(`${baseURL}/api/pgp`, { headers: H })
  await request.delete(`${baseURL}/api/pgp/publics`, { headers: H })
}

async function appendRaw(mailbox: MB, raw: Buffer) {
  await mailbox.with(async (c) => { await c.append('INBOX', raw, [], new Date()) })
}

async function sourceOf(mailbox: MB, subject: string): Promise<Buffer> {
  return mailbox.with(async (c) => {
    const lock = await c.getMailboxLock('INBOX')
    try {
      for await (const m of c.fetch('1:*', { envelope: true, source: true })) {
        if (m.envelope?.subject === subject && m.source) return m.source
      }
    } finally { lock.release() }
    throw new Error(`no message ${subject}`)
  })
}

const bytesOf = async (dl: Download) => fs.readFileSync((await dl.path())!)
const openMail = (app: Page, subject: string) => app.getByText(subject).first().click({ position: { x: 2, y: 2 } })
const modal = (app: Page) => app.locator('.preview-modal')

/** The first PDF page canvas: drawn (dark middle of the square), with a white corner. */
async function expectSquareDrawn(app: Page) {
  const canvas = modal(app).locator('canvas.pdf-page').first()
  await expect(canvas).toBeVisible()
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext('2d')!
    const at = (x: number, y: number) => Array.from(ctx.getImageData(Math.floor(c.width * x), Math.floor(c.height * y), 1, 1).data)
    return { middle: at(0.5, 0.5), corner: at(0.02, 0.02) }
  }), { timeout: 15_000 }).toEqual({ middle: [0, 0, 0, 255], corner: [255, 255, 255, 255] })
  await expect(modal(app).locator('iframe')).toHaveCount(0)
}

test.describe('pgp encrypted attachments', () => {
  test('a mail that only wraps encrypted.asc opens decrypted, with its inner attachment', async ({ app, mailbox, request, baseURL, user }) => {
    await resetPgp(request, baseURL!)
    const me = await makeKey({ email: user })
    expect((await request.put(`${baseURL}/api/pgp`, { headers: H, data: { privateAsc: me.privateKey } })).status()).toBe(200)
    await appendRaw(mailbox, await encryptedAscWrapper({
      from: 'Max Muster <max@example.test>', to: user, subject: 'Wrapped secret', text: 'Der Inhalt im Umschlag',
      attachments: [{ filename: 'plan.txt', content: 'Plan B', contentType: 'text/plain' }], publicKey: me.publicKey
    }))
    await app.reload()
    await openMail(app, 'Wrapped secret')
    await expect(app.locator('.pgp-banner')).toContainText('decrypted')
    await expect(app.locator('.message-content').getByText('Der Inhalt im Umschlag')).toBeVisible()
    await expect(app.locator('.attachment-item', { hasText: 'plan.txt' })).toBeVisible()
    await expect(app.locator('.attachment-item', { hasText: 'encrypted.asc' })).toHaveCount(0)
    await resetPgp(request, baseURL!)
  })

  test('a plain PDF attachment is previewed: PDF.js draws the page, Download saves the original', async ({ app, mailbox, user }) => {
    await appendRaw(mailbox, await withAttachments({
      from: 'Max Muster <max@example.test>', to: user, subject: 'Plain PDF', text: 'Ein PDF.',
      attachments: [{ filename: 'square.pdf', content: PDF, contentType: 'application/pdf' }]
    }))
    await app.reload()
    await openMail(app, 'Plain PDF')
    await app.locator('.attachment-item', { hasText: 'square.pdf' }).locator('.att-main').click()
    await expect(modal(app).locator('.preview-title')).toHaveText('square.pdf')
    await expectSquareDrawn(app)
    const [dl] = await Promise.all([app.waitForEvent('download'), modal(app).getByRole('button', { name: 'Download' }).click()])
    expect(dl.suggestedFilename()).toBe('square.pdf')
    expect((await bytesOf(dl)).equals(PDF)).toBe(true)
  })

  test.describe('encrypted files', () => {
    test.use({ allowApiErrors: [[/\/decrypted(\/info)?\?folder=\S* -> 423/, /POST \/api\/pgp\/unlock -> 401/, /status of 4(23|01)/], { scope: 'test' }] })
    test('locked key: unlock in the preview, .asc text and .gpg PDF open decrypted, Download saves the plaintext, the server copy is unchanged', async ({ app, mailbox, request, baseURL, user }) => {
      test.setTimeout(90_000)
      await resetPgp(request, baseURL!)
      const me = await makeKey({ email: user, passphrase: PASS })
      // Stored locked: no passphrase given.
      expect((await request.put(`${baseURL}/api/pgp`, { headers: H, data: { privateAsc: me.privateKey } })).status()).toBe(200)
      const gpg = await encryptFile(PDF, me.publicKey, { filename: 'report.pdf' })
      const asc = await encryptFile(Buffer.from(NOTE), me.publicKey, { armor: true })
      await appendRaw(mailbox, await withAttachments({
        from: 'Max Muster <max@example.test>', to: user, subject: 'Encrypted files', text: 'Anbei zwei Dateien.',
        attachments: [
          { filename: 'report.pdf.gpg', content: gpg, contentType: 'application/octet-stream' },
          { filename: 'notes.txt.asc', content: asc, contentType: 'application/pgp-encrypted' }
        ]
      }))
      await app.reload()
      await openMail(app, 'Encrypted files')
      await expect(app.locator('.message-content').getByText('Anbei zwei Dateien.')).toBeVisible()
      const ascItem = app.locator('.attachment-item', { hasText: 'notes.txt.asc' })
      await expect(ascItem.locator('.att-main')).toHaveAttribute('title', 'Decrypt and preview notes.txt.asc')

      // Locked: the preview asks; a wrong passphrase first.
      await ascItem.locator('.att-main').click()
      await expect(modal(app)).toContainText('Your private key is locked')
      await modal(app).getByPlaceholder('Key passphrase').fill('falsch')
      await modal(app).getByRole('button', { name: 'Unlock' }).click()
      await expect(modal(app).getByRole('alert')).toContainText('Wrong passphrase')
      await modal(app).getByPlaceholder('Key passphrase').fill(PASS)
      await modal(app).getByRole('button', { name: 'Unlock' }).click()
      await expect(modal(app).locator('pre.preview-text')).toHaveText(NOTE)
      await expect(modal(app).locator('.preview-title')).toHaveText('notes.txt')
      const [dlNote] = await Promise.all([app.waitForEvent('download'), modal(app).getByRole('button', { name: 'Download' }).click()])
      expect(dlNote.suggestedFilename()).toBe('notes.txt')
      expect((await bytesOf(dlNote)).toString('utf-8')).toBe(NOTE)
      await app.keyboard.press('Escape')
      await expect(modal(app)).toHaveCount(0)

      // Now unlocked: the binary .gpg PDF opens in the PDF frame.
      await app.locator('.attachment-item', { hasText: 'report.pdf.gpg' }).locator('.att-main').click()
      await expect(modal(app).locator('.preview-title')).toHaveText('report.pdf')
      await expectSquareDrawn(app)
      const [dlPdf] = await Promise.all([app.waitForEvent('download'), modal(app).getByRole('button', { name: 'Download' }).click()])
      expect(dlPdf.suggestedFilename()).toBe('report.pdf')
      expect((await bytesOf(dlPdf)).equals(PDF)).toBe(true)
      await modal(app).getByRole('button', { name: 'Close preview' }).click()

      // The list's ⬇ still saves the original, encrypted file.
      const [dlOrig] = await Promise.all([app.waitForEvent('download'), app.locator('.attachment-item', { hasText: 'report.pdf.gpg' }).locator('.att-download').click()])
      expect(dlOrig.suggestedFilename()).toBe('report.pdf.gpg')
      expect((await bytesOf(dlOrig)).equals(gpg)).toBe(true)

      // Server side: the mail is unchanged, the attachments are still ciphertext.
      const parsed = await simpleParser(await sourceOf(mailbox, 'Encrypted files'))
      expect(parsed.attachments.map((a) => a.filename)).toEqual(['report.pdf.gpg', 'notes.txt.asc'])
      expect(parsed.attachments[0].content.equals(gpg)).toBe(true)
      expect(parsed.attachments[1].content.toString('utf-8')).toContain('-----BEGIN PGP MESSAGE-----')
      await resetPgp(request, baseURL!)
    })
  })

  test('an encrypted.asc next to a real text stays a file: decrypted on click, signature verified, its attachment downloads decrypted', async ({ app, mailbox, request, baseURL, user }) => {
    await resetPgp(request, baseURL!)
    const [me, sender] = await Promise.all([makeKey({ email: user }), makeKey({ email: 'max@example.test' })])
    expect((await request.put(`${baseURL}/api/pgp`, { headers: H, data: { privateAsc: me.privateKey, publicAsc: sender.publicKey } })).status()).toBe(200)
    const plan = Buffer.from([0, 1, 2, 250, 251, 252, 13, 10])
    await appendRaw(mailbox, await encryptedAscWrapper({
      from: 'Max Muster <max@example.test>', to: user, subject: 'Forwarded secret', text: 'Der innere Text ✓',
      outerText: 'Hallo Erika, die verschlüsselte Nachricht hängt an. Viele Grüße, Max',
      attachments: [{ filename: 'plan.bin', content: plan, contentType: 'application/octet-stream' }],
      publicKey: me.publicKey, signWith: sender.privateKey
    }))
    await app.reload()
    await openMail(app, 'Forwarded secret')
    // The sender's own text stays the message; the file is offered for decryption.
    await expect(app.locator('.message-content').getByText('die verschlüsselte Nachricht hängt an')).toBeVisible()
    await app.locator('.attachment-item', { hasText: 'encrypted.asc' }).locator('.att-main').click()
    await expect(modal(app).locator('.preview-title')).toHaveText('encrypted.txt')
    await expect(modal(app).locator('pre.preview-text')).toContainText('Der innere Text ✓')
    await expect(modal(app).getByTestId('preview-signature')).toHaveText('✓ signature verified')
    const [dl] = await Promise.all([app.waitForEvent('download'), modal(app).locator('.preview-parts').getByRole('button', { name: /plan\.bin/ }).click()])
    expect(dl.suggestedFilename()).toBe('plan.bin')
    expect((await bytesOf(dl)).equals(plan)).toBe(true)
    await resetPgp(request, baseURL!)
  })

  test.describe('cannot decrypt', () => {
    test.use({ allowApiErrors: [[/\/decrypted(\/info)?\?folder=\S* -> (409|422)/, /status of 4(09|22)/], { scope: 'test' }] })
    test('a file for another key, and an account without a key, are explained in the preview', async ({ app, mailbox, request, baseURL, user }) => {
      await resetPgp(request, baseURL!)
      const [me, other] = await Promise.all([makeKey({ email: user }), makeKey({ email: 'max@example.test' })])
      await appendRaw(mailbox, await withAttachments({
        from: 'Max Muster <max@example.test>', to: user, subject: 'Not for me', text: 'Falscher Schlüssel.',
        attachments: [{ filename: 'other.pdf.gpg', content: await encryptFile(PDF, other.publicKey), contentType: 'application/octet-stream' }]
      }))
      await app.reload()
      await openMail(app, 'Not for me')
      const item = app.locator('.attachment-item', { hasText: 'other.pdf.gpg' }).locator('.att-main')

      await item.click()
      await expect(modal(app).getByRole('alert')).toContainText('No OpenPGP private key is set up for this account')
      await expect(modal(app).getByRole('button', { name: 'Download' })).toHaveCount(0)
      await app.keyboard.press('Escape')

      expect((await request.put(`${baseURL}/api/pgp`, { headers: H, data: { privateAsc: me.privateKey } })).status()).toBe(200)
      await item.click()
      await expect(modal(app).getByRole('alert')).toContainText(/encrypted to a key that is not set up in Leoposta \(key ID [0-9A-F]{16}\)/)
      await app.keyboard.press('Escape')
      await resetPgp(request, baseURL!)
    })
  })
})
