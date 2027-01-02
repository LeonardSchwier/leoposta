import contract from '../../docs/contracts/mail-signatures.json' with { type: 'json' }
import crypto from 'node:crypto'
import type { APIRequestContext, Page } from '@playwright/test'
import { simpleParser } from 'mailparser'
import { test, expect, TOKEN, accountBody, type Mailbox } from './fixtures'
import { openPreferences } from './helpers-actions'
import { Dav } from './dav'
import { crl, decryptCms, encryptCms, mail, opaqueBody, pkcs12, root, signedMail, textPart, verifyMail } from '../../server/fixtures/smimePki.js'
import { fillMessage, newRecipient, openCompose, openMessage, sentPath, typeRecipients, unique } from './helpers-sending'

const as = (email: string) => ({ 'x-leoposta-token': TOKEN, 'x-account': email })
const FILE_PASSWORD = 'file password'
const PASS = 'Passphrase für S/MIME ✓'

async function reset(request: APIRequestContext, baseURL: string, user: string) {
  const list = async (what: string) => (await request.get(`${baseURL}/api/smime/${what}`, { headers: as(user) })).json()
  for (const c of (await list('status')).certificates) await request.delete(`${baseURL}/api/smime/certificates/${c.fingerprint}`, { headers: as(user) })
  for (const r of (await list('recipients')).recipients) await request.delete(`${baseURL}/api/smime/recipients/${encodeURIComponent(r.address)}/${r.fingerprint}`, { headers: as(user) })
  for (const a of (await list('authorities')).authorities) await request.delete(`${baseURL}/api/smime/authorities/${a.fingerprint}`, { headers: as(user) })
  for (const l of (await list('revocations')).revocations) await request.delete(`${baseURL}/api/smime/revocations/${l.fingerprint}`, { headers: as(user) })
}

const append = (mailbox: Mailbox, raw: Buffer) => mailbox.with(async (c) => { await c.append('INBOX', raw, [], new Date()) })

async function sourceOf(mb: Mailbox, folder: string, subject: string): Promise<Buffer> {
  const msg = await mb.waitFor(folder, (all) => all.find((m) => m.subject === subject), 20_000)
  return Buffer.from(msg.source ?? '')
}

const settings = (app: Page) => app.getByTestId('smime-settings')

test.describe('S/MIME', () => {
  test.use({ allowApiErrors: [['POST /api/smime/import -> 400', 'POST /api/smime/unlock -> 401', /status of 40[01]/], { scope: 'test' }] })

  test('a message to oneself uses the imported certificate before any recipient has been learned', async ({ app, request, baseURL, user, mailbox }) => {
    await reset(request, baseURL!, user)
    const mine = root().issue({ email: user })
    const data = { file: pkcs12(mine, FILE_PASSWORD).toString('base64'), password: FILE_PASSWORD, passphrase: PASS }
    expect((await request.post(baseURL + '/api/smime/import', { headers: as(user), data })).status()).toBe(200)
    const subject = unique('Personal reminder')
    await openCompose(app)
    await typeRecipients(app, 'to', user)
    await fillMessage(app, subject, 'For my eyes only')
    const compose = app.locator('.modal.compose')
    await compose.locator('label.pgp-toggle').filter({ hasText: 'Encrypt' }).click()
    await expect(compose.getByLabel('Sign and encrypt with')).toHaveValue('smime')
    await compose.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(compose).toHaveCount(0, { timeout: 30_000 })
    for (const folder of ['INBOX', 'Sent']) {
      const source = await sourceOf(mailbox, folder, subject)
      expect(source.toString()).not.toContain('For my eyes only')
      const cms = (await simpleParser(source)).attachments[0].content
      expect((await simpleParser(decryptCms(mine, cms))).text?.trim()).toBe('For my eyes only')
    }
  })

  test('All Inboxes keeps the other certificate open when one key is locked', async ({ app, request, baseURL, user, mailbox }) => {
    test.setTimeout(120_000)
    await reset(request, baseURL!, user)
    const other = await newRecipient('other')
    const added = await request.post(baseURL + '/api/accounts', { headers: as(user), data: accountBody(other.email) })
    expect(added.status()).toBe(200)
    const authority = root()
    const names = ['First appointment', 'Second appointment']
    const date = '12.01.' + (new Date().getFullYear() + 1) + ' um 14 Uhr'
    for (const [i, box] of [mailbox, other].entries()) {
      const headers = as(box.email)
      await new Dav(box.email).mkcalendar('personal', 'Personal')
      const certs = [authority.issue({ email: box.email }), authority.issue({ email: box.email })]
      for (const [index, cert] of certs.entries()) {
        const passphrase = i === index ? PASS : 'The old passphrase'
        const data = { file: pkcs12(cert, FILE_PASSWORD).toString('base64'), password: FILE_PASSWORD, passphrase }
        expect((await request.post(baseURL + '/api/smime/import', { headers, data })).status()).toBe(200)
      }
      expect((await request.post(baseURL + '/api/smime/unlock', { headers, data: { passphrase: PASS } })).status()).toBe(200)
      const data = Buffer.from(textPart('Private message ' + i + '. Passt dir der ' + date + '?'))
      await append(box, mail(opaqueBody(encryptCms(certs, data)), { from: 'max@example.test', to: box.email, subject: names[i] }))
    }
    await app.reload()
    await app.locator('.sidebar .folder-item', { hasText: 'All Inboxes' }).click()
    const details = app.getByRole('region', { name: 'Found in this message' })
    for (const i of [1, 0]) {
      await openMessage(app, names[i])
      await expect(app.locator('.message-content')).toContainText('Private message ' + i)
      await expect(details).toContainText(date)
    }
    await app.locator('.pgp-banner').getByRole('button', { name: /Lock key/ }).click()
    await expect(app.locator('.message-content')).not.toContainText('Private message 0')
    await expect(details).toHaveCount(0)
    await openMessage(app, names[1])
    await expect(app.locator('.message-content')).toContainText('Private message 1')
    await expect(details).toContainText(date)
    for (const [i, box] of [mailbox, other].entries()) {
      const status = await (await request.get(baseURL + '/api/smime/status', { headers: as(box.email) })).json()
      expect(status.certificates.filter((c: { unlocked: boolean }) => c.unlocked)).toHaveLength(i)
      expect((await sourceOf(box, 'INBOX', names[i])).toString()).not.toContain('Private message')
    }
  })

  test('import, trust, learn a certificate from a signed mail, then send and read signed and encrypted mail', async ({ app, request, baseURL, user, mailbox }) => {
    test.setTimeout(120_000)
    await reset(request, baseURL!, user)
    const max = await newRecipient('max')
    const authority = root('Example Test Root')
    const mine = authority.issue({ email: user })
    const theirs = authority.issue({ email: max.email, name: 'Max Muster' })
    const [signed, secret] = [unique('Signed by Max'), unique('Secret for Max')]
    const mismatch = unique('Unrelated sender')
    const other = contract.authors.find(author => author.mailbox && !author.matches)!
    await append(mailbox, signedMail(theirs, 'Unrelated header', { from: other.from, to: user, subject: mismatch }))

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
    await expect(app.getByTestId('pgp-signed')).toContainText('revocation status unknown')
    const importList = async (buffer: Buffer) => {
      await openPreferences(app, 'Accounts')
      await app.locator('#smime-crl').setInputFiles({ name: 'issuer.crl', mimeType: 'application/pkix-crl', buffer })
      await settings(app).getByRole('button', { name: 'Import revocation list' }).click()
      await expect(settings(app)).toContainText('Revocation list updated')
      await expect(app.getByTestId('smime-revocations')).toContainText('Example Test Root')
    }
    await importList(crl(authority))
    await app.keyboard.press('Escape')
    await app.reload()

    await openMessage(app, signed)
    await expect(app.getByTestId('pgp-signed')).toContainText('signature verified')
    await expect(app.getByTestId('pgp-signer')).toContainText(`Signed by ${max.email}`)
    await expect(app.getByTestId('pgp-signer')).toContainText('issued by Example Test Root')
    const [subject, date, recipients] = contract.unsigned
    await expect(app.getByTestId('pgp-signer')).toContainText(`The ${subject}, ${date} and ${recipients} are unsigned`)
    await expect(app.getByTestId('pgp-signer')).toContainText('Checked against local revocation lists')
    await expect(app.locator('.message-content')).toContainText('Hello from Max')
    await openMessage(app, mismatch)
    await expect(app.getByTestId('pgp-signed')).toContainText('not the sender')
    await expect(app.locator('.pgp-chip.verified')).toHaveCount(0)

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
    await importList(crl(authority, [theirs]))
    await app.keyboard.press('Escape')
    await expect(app.locator('.pgp-chip.verified')).toHaveCount(0)
    await app.reload()
    await openMessage(app, signed)
    await expect(app.getByTestId('pgp-signed')).toContainText('certificate revoked')
    await expect(app.locator('.pgp-chip.verified')).toHaveCount(0)
    const lookup = await request.post(`${baseURL}/api/smime/lookup`, { headers: as(user), data: { recipients: [max.email] } })
    expect(await lookup.json()).toEqual({ found: [], missing: [max.email] })
    await openPreferences(app, 'Accounts')
    app.once('dialog', (dialog) => { void dialog.accept() })
    await settings(app).getByRole('button', { name: 'Remove revocation list for Example Test Root' }).click()
    await expect(settings(app)).toContainText('Revocation list removed')
    await expect(app.getByTestId('smime-revocations')).not.toContainText('Example Test Root')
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
