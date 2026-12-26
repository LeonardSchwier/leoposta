import crypto from 'node:crypto'
import type { APIRequestContext, Page } from '@playwright/test'
import { simpleParser } from 'mailparser'
import { test, expect, TOKEN, type Mailbox } from './fixtures'
import { openPreferences } from './helpers-actions'
import { decryptCms, encryptCms, mail, opaqueBody, pkcs12, root, signedMail, textPart, verifyMail } from '../../server/fixtures/smimePki.js'
import { fillMessage, newRecipient, openCompose, openMessage, sentPath, typeRecipients, unique } from './helpers-sending'

const as = (email: string) => ({ 'x-leoposta-token': TOKEN, 'x-account': email })
const FILE_PASSWORD = 'file password'
const PASS = 'Passphrase für S/MIME ✓'

async function reset(request: APIRequestContext, baseURL: string, user: string) {
  const list = async (what: string) => (await request.get(`${baseURL}/api/smime/${what}`, { headers: as(user) })).json()
  for (const c of (await list('status')).certificates) await request.delete(`${baseURL}/api/smime/certificates/${c.fingerprint}`, { headers: as(user) })
  for (const r of (await list('recipients')).recipients) await request.delete(`${baseURL}/api/smime/recipients/${encodeURIComponent(r.address)}/${r.fingerprint}`, { headers: as(user) })
  for (const a of (await list('authorities')).authorities) await request.delete(`${baseURL}/api/smime/authorities/${a.fingerprint}`, { headers: as(user) })
}

const append = (mailbox: Mailbox, raw: Buffer) => mailbox.with(async (c) => { await c.append('INBOX', raw, [], new Date()) })

async function sourceOf(mb: Mailbox, folder: string, subject: string): Promise<Buffer> {
  const msg = await mb.waitFor(folder, (all) => all.find((m) => m.subject === subject), 20_000)
  return Buffer.from(msg.source ?? '')
}

const settings = (app: Page) => app.getByTestId('smime-settings')

test.describe('S/MIME', () => {
  test.use({ allowApiErrors: [['POST /api/smime/import -> 400', 'POST /api/smime/unlock -> 401', /status of 40[01]/], { scope: 'test' }] })

  test('import, trust, learn a certificate from a signed mail, then send and read signed and encrypted mail', async ({ app, request, baseURL, user, mailbox }) => {
    test.setTimeout(120_000)
    await reset(request, baseURL!, user)
    const max = await newRecipient('max')
    const authority = root('Example Test Root')
    const mine = authority.issue({ email: user })
    const theirs = authority.issue({ email: max.email, name: 'Max Muster' })
    const [signed, secret] = [unique('Signed by Max'), unique('Secret for Max')]

    await append(mailbox, signedMail(theirs, 'Hello from Max', { from: `Max Muster <${max.email}>`, to: user, subject: signed }))
    await app.reload()
    await openMessage(app, signed)
    await expect(app.getByTestId('pgp-signed')).toContainText('unknown certificate authority')
    await expect(app.locator('.pgp-chip.verified')).toHaveCount(0)

    await openPreferences(app, 'Accounts')
    await expect(app.getByTestId('smime-own')).toContainText('No certificate for this account yet')
    await app.locator('#smime-file').setInputFiles({ name: 'mine.p12', mimeType: 'application/x-pkcs12', buffer: pkcs12(mine, FILE_PASSWORD) })
    await app.locator('#smime-file-password').fill('wrong')
    await app.locator('#smime-passphrase').fill(PASS)
    await app.locator('#smime-repeat').fill(PASS)
    await settings(app).getByRole('button', { name: 'Import certificate' }).click()
    await expect(settings(app)).toContainText('Wrong password for this certificate file')
    await app.locator('#smime-file-password').fill(FILE_PASSWORD)
    await settings(app).getByRole('button', { name: 'Import certificate' }).click()
    await expect(app.getByTestId('smime-own')).toContainText(user)
    app.once('dialog', (dialog) => { void dialog.accept() })
    await app.locator('#smime-authority').setInputFiles({ name: 'root.crt', mimeType: 'application/x-x509-ca-cert', buffer: Buffer.from(authority.pem) })
    await expect(app.getByTestId('smime-authorities')).toContainText('Example Test Root')
    await app.keyboard.press('Escape')
    await app.reload()

    await openMessage(app, signed)
    await expect(app.getByTestId('pgp-signed')).toContainText('signature verified')
    await expect(app.getByTestId('pgp-signer')).toContainText(`Signed by ${max.email}`)
    await expect(app.getByTestId('pgp-signer')).toContainText('Not signed: subject, date and recipients')
    await expect(app.getByTestId('pgp-signer')).toContainText('Not checked: whether the certificate was revoked')
    await expect(app.locator('.message-content')).toContainText('Hello from Max')

    await openCompose(app)
    const compose = app.locator('.modal.compose')
    await typeRecipients(app, 'to', max.email)
    await fillMessage(app, secret, 'Only for Max ✓')
    await compose.locator('label.pgp-toggle').filter({ hasText: 'Sign' }).click()
    await compose.locator('label.pgp-toggle').filter({ hasText: 'Encrypt' }).click()
    await expect(compose.getByLabel('Sign and encrypt with')).toHaveValue('smime')
    await compose.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(compose.locator('.pgp-pass')).toContainText('Your S/MIME key')
    await compose.getByPlaceholder('Key passphrase').fill('wrong')
    await compose.getByRole('button', { name: 'Unlock and send' }).click()
    await expect(compose.locator('.pgp-pass [role=alert]')).toContainText('Wrong passphrase')
    await compose.getByPlaceholder('Key passphrase').fill(PASS)
    await compose.getByRole('button', { name: 'Unlock and send' }).click()
    await expect(compose).toHaveCount(0, { timeout: 30_000 })

    const delivered = await sourceOf(max, 'INBOX', secret)
    expect(delivered.toString()).not.toContain('Only for Max')
    const cms = (await simpleParser(delivered)).attachments[0].content
    const inner = decryptCms(theirs, cms)
    const opened = await simpleParser(verifyMail(inner, authority))
    expect(opened.text?.trim()).toBe('Only for Max ✓')

    await sentPath(mailbox)
    const copy = await sourceOf(mailbox, 'Sent', secret)
    expect(copy.toString()).not.toContain('Only for Max')
    await append(mailbox, copy)
    await app.reload()
    await openMessage(app, secret)
    await expect(app.locator('.message-content')).toContainText('Only for Max ✓')
    await expect(app.locator('.pgp-chip.verified')).toContainText('signature verified')

    await app.locator('.pgp-banner').getByRole('button', { name: /Lock key/ }).click()
    await expect(app.locator('.message-content')).not.toContainText('Only for Max')
    await app.getByPlaceholder('Key passphrase').fill(PASS)
    await app.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(app.locator('.message-content')).toContainText('Only for Max ✓')
    await reset(request, baseURL!, user)
  })

  test('a changed signed mail and an encrypted mail for someone else are named, not shown as good', async ({ app, request, baseURL, user, mailbox }) => {
    await reset(request, baseURL!, user)
    const authority = root('Example Test Root')
    const max = authority.issue({ email: 'max@example.test' })
    expect((await request.post(`${baseURL}/api/smime/authorities`, { headers: as(user), data: { file: authority.der.toString('base64'), confirm: crypto.createHash('sha256').update(authority.der).digest('hex').toUpperCase() } })).status()).toBe(200)
    const [changed, foreign] = [unique('Changed'), unique('Foreign')]
    const good = signedMail(max, 'Pay 10 euros', { from: 'max@example.test', to: user, subject: changed }).toString()
    await append(mailbox, Buffer.from(good.replace('Pay 10', 'Pay 90')))
    await append(mailbox, mail(opaqueBody(encryptCms([max], Buffer.from(textPart('Not for you')))), { from: 'max@example.test', to: user, subject: foreign }))
    await app.reload()
    await openMessage(app, changed)
    await expect(app.getByTestId('pgp-signed')).toContainText('signature invalid')
    await openMessage(app, foreign)
    await expect(app.locator('.pgp-banner')).toContainText('No S/MIME certificate is set up for this account')
    await expect(app.locator('.message-content')).not.toContainText('Not for you')
    await reset(request, baseURL!, user)
  })
})
