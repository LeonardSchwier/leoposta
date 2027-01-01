import publicImport from '../../docs/contracts/public-key-import.json' with { type: 'json' }
import * as openpgp from 'openpgp'
import contract from '../../docs/contracts/mail-signatures.json' with { type: 'json' }
import fs from 'node:fs'
import path from 'node:path'
import { test, expect, TOKEN, smtpLog } from './fixtures'
import { openPreferences } from './helpers-actions'
import { makeKey, inlineEncrypted, pgpMimeEncrypted, signedEntity, multipartSigned } from '../../server/fixtures/pgpMail.js'
import type { APIRequestContext, Page } from '@playwright/test'
import { dataDir as projectDataDir } from './stateDir'
import { newRecipient, openMessage, unique } from './helpers-sending'
import { Dav } from './dav'

const H = { 'x-leoposta-token': TOKEN }
const PASS = 'correct horse battery staple'

async function resetPgp(request: APIRequestContext, baseURL: string) {
  await request.delete(`${baseURL}/api/pgp`, { headers: H })
  await request.delete(`${baseURL}/api/pgp/publics`, { headers: H })
}

async function appendRaw(mailbox: { with: <T>(fn: (c: import('imapflow').ImapFlow) => Promise<T>) => Promise<T> }, raw: Buffer) {
  await mailbox.with(async (c) => { await c.append('INBOX', raw, [], new Date()) })
}

async function openPgpSettings(app: Page) {
  await openPreferences(app)
  await app.locator('#pgp-private').scrollIntoViewIfNeeded()
}

test.describe('pgp', () => {
  test.describe('key setup', () => {
    test.use({ allowApiErrors: [['PUT /api/pgp -> 400', /status of 400/], { scope: 'test' }] })
    test('a rejected public key file leaves the saved fingerprint and unread mail unchanged', async ({ app, request, baseURL, mailbox, user }) => {
      const { publicKeyCount, sent, markRead } = publicImport.afterRejection
      const fingerprints = async () => {
        const response = await request.get(`${baseURL}/api/pgp/publics`, { headers: H })
        expect(response.status()).toBe(200)
        const { keys } = await response.json() as { keys: { fingerprint: string }[] }
        return keys.map(key => key.fingerprint)
      }
      const subject = unique('Unread during public key import')
      await mailbox.seed('INBOX', [{ subject, text: 'Keep this message unread.' }])
      const before = await mailbox.messages('INBOX')
      expect(before).toHaveLength(1)
      expect(before[0].subject).toBe(subject)
      expect(before[0].flags).not.toContain('\\Seen')
      const submissions = () => smtpLog().filter(entry => entry.from === user).length
      expect(submissions()).toBe(0)
      const { publicKey } = await makeKey({ email: publicImport.address })
      const fingerprint = (await openpgp.readKey({ armoredKey: publicKey })).getFingerprint().toUpperCase()
      try {
        await resetPgp(request, baseURL!)
        expect(await fingerprints()).toEqual([])
        await openPgpSettings(app)
        const field = app.locator('#pgp-public')
        const save = app.getByRole('button', { name: 'Save PGP key', exact: true })
        await field.fill(publicKey)
        await save.click()
        await expect(app.locator('.pgp-ok')).toContainText('Public key added')
        const saved = await fingerprints()
        expect(saved).toEqual([fingerprint])
        await field.fill(publicImport.rejectedText)
        await save.click()
        await expect(app.locator('.pgp-err')).toContainText('Not a valid OpenPGP public key')
        const remaining = await fingerprints()
        expect(remaining).toHaveLength(publicKeyCount)
        expect(remaining).toEqual(saved)
        const after = await mailbox.messages('INBOX')
        expect(after).toHaveLength(1)
        expect(after[0].uid).toBe(before[0].uid)
        expect(after[0].source).toBe(before[0].source)
        expect(after[0].flags.includes('\\Seen')).toBe(markRead)
        expect(submissions()).toBe(sent)
      } finally {
        await resetPgp(request, baseURL!)
        expect(await fingerprints()).toEqual([])
      }
    })

    test('wrong passphrase is a clear error and stores nothing; the right one stores the key in LEOPOSTA_DATA_DIR', async ({ app, request, baseURL, user }, info) => {
      await resetPgp(request, baseURL!)
      const legacy = path.resolve('server/pgp_private.asc')
      const legacyStat = () => (fs.existsSync(legacy) ? (({ size, mtimeMs }) => ({ size, mtimeMs }))(fs.statSync(legacy)) : null)
      const legacyBefore = legacyStat()
      const key = await makeKey({ email: 'me@example.test', passphrase: PASS })
      await openPgpSettings(app)
      await app.locator('#pgp-private').fill(key.privateKey)
      await app.locator('#pgp-public').fill(key.publicKey)
      await app.locator('#pgp-passphrase').fill('not the passphrase')
      await app.getByRole('button', { name: /Save PGP|Save key/i }).click()
      await expect(app.locator('.pgp-err')).toContainText('Wrong passphrase for this private key')
      expect((await (await request.get(`${baseURL}/api/pgp/status`, { headers: H })).json()).hasPrivateKey).toBe(false)

      await app.locator('#pgp-passphrase').fill(PASS)
      await app.getByRole('button', { name: /Save PGP|Save key/i }).click()
      await expect(app.locator('.pgp-ok')).toContainText('PGP key saved and unlocked')
      await expect(app.getByTestId('pgp-state')).toContainText('unlocked')
      const dataDir = path.resolve(projectDataDir(info.project.name))
      const id = (await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()).find((a: { email: string }) => a.email === user).id
      const priv = path.join(dataDir, 'pgp-keys', `${id}.asc`)
      expect(fs.existsSync(path.join(dataDir, 'pgp_private.asc'))).toBe(false)
      expect(fs.existsSync(priv)).toBe(true)
      expect(fs.statSync(priv).mode & 0o777).toBe(0o600)
      for (const f of fs.readdirSync(dataDir, { recursive: true }) as string[]) {
        const p = path.join(dataDir, f)
        if (fs.statSync(p).isFile()) expect(fs.readFileSync(p, 'utf8')).not.toContain(PASS)
      }
      expect(legacyStat(), 'server/pgp_private.asc untouched').toEqual(legacyBefore)
      expect(fs.existsSync(path.resolve('server/pgp-keys', `${id}.asc`)), 'no key in server/pgp-keys').toBe(false)

      await app.getByTestId('pgp-state').getByRole('button', { name: 'Lock key' }).click()
      await expect(app.getByTestId('pgp-state')).toContainText('locked')
      await app.getByLabel('PGP key passphrase').fill(PASS)
      await app.getByTestId('pgp-state').getByRole('button', { name: 'Unlock' }).click()
      await expect(app.getByTestId('pgp-state')).toContainText('unlocked')
      await resetPgp(request, baseURL!)
    })
  })

  test.describe('reading encrypted mail', () => {
    test.use({ allowApiErrors: [['POST /api/pgp/unlock -> 401', /status of 401/], { scope: 'test' }] })
    test('inline and PGP/MIME messages decrypt; lock hides them; unlock in the message view (wrong passphrase first)', async ({ app, mailbox, request, baseURL, user }) => {
      await resetPgp(request, baseURL!)
      const me = await makeKey({ email: user, passphrase: PASS })
      const sender = await makeKey({ email: 'alice@example.test' })
      expect((await request.put(`${baseURL}/api/pgp`, { headers: H, data: { privateAsc: me.privateKey, publicAsc: sender.publicKey, passphrase: PASS } })).status()).toBe(200)

      await appendRaw(mailbox, await inlineEncrypted({ from: 'Alice <alice@example.test>', to: user, subject: 'Inline secret', text: 'The inline plaintext — ünïcode ✓', publicKey: me.publicKey, signWith: sender.privateKey }))
      await appendRaw(mailbox, await pgpMimeEncrypted({
        from: 'Alice <alice@example.test>', to: user, subject: 'MIME secret', text: 'The PGP/MIME plaintext',
        attachments: [{ filename: 'plan.txt', content: 'attachment body', contentType: 'text/plain' }], publicKey: me.publicKey
      }))
      await app.reload()

      await app.getByText('Inline secret').first().click({ position: { x: 2, y: 2 } })
      await expect(app.locator('.pgp-banner')).toContainText('decrypted')
      await expect(app.locator('.pgp-chip')).toContainText('signature verified')
      await expect(app.locator('.message-content').getByText('The inline plaintext — ünïcode ✓')).toBeVisible()
      await expect(app.locator('.message-content')).not.toContainText('BEGIN PGP MESSAGE')

      await app.getByText('MIME secret').first().click({ position: { x: 2, y: 2 } })
      await expect(app.locator('.message-content').getByText('The PGP/MIME plaintext')).toBeVisible()
      await expect(app.getByText('plan.txt').first()).toBeVisible()
      await expect(app.getByText('encrypted.asc')).toHaveCount(0)

      await app.getByRole('button', { name: /Lock key/ }).click()
      await expect(app.locator('.message-content').getByText('The PGP/MIME plaintext')).toHaveCount(0)
      await app.getByText('Inline secret').first().click({ position: { x: 2, y: 2 } })
      await expect(app.locator('.pgp-banner')).toContainText('cannot decrypt')
      await expect(app.locator('.message-content').getByText('The inline plaintext — ünïcode ✓')).toHaveCount(0)

      const pass = app.getByPlaceholder('Key passphrase')
      await pass.fill('wrong')
      await app.getByRole('button', { name: 'Unlock', exact: true }).click()
      await expect(app.locator('.pgp-unlock-err')).toContainText('Wrong passphrase. The key stays locked.')
      await pass.fill(PASS)
      await app.getByRole('button', { name: 'Unlock', exact: true }).click()
      await expect(app.locator('.message-content').getByText('The inline plaintext — ünïcode ✓')).toBeVisible()
      await resetPgp(request, baseURL!)
    })
  })

  test('locking a key hides an extracted appointment until the message is opened again', async ({ app, mailbox, request, baseURL, user }) => {
    await resetPgp(request, baseURL!)
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const me = await makeKey({ email: user, passphrase: PASS })
    expect((await request.put(baseURL + '/api/pgp', { headers: H, data: { privateAsc: me.privateKey, passphrase: PASS } })).status()).toBe(200)
    const subject = unique('Meeting')
    const date = '12.01.' + (new Date().getFullYear() + 1) + ' um 14 Uhr'
    await appendRaw(mailbox, await inlineEncrypted({ from: 'alice@example.test', to: user, subject, text: 'Passt dir der ' + date + '?', publicKey: me.publicKey }))
    await app.reload()
    await openMessage(app, subject)
    const event = app.getByRole('region', { name: 'Found in this message' })
    await expect(event).toContainText(date)
    await app.getByRole('button', { name: /Lock key/ }).click()
    await expect(app.locator('.pgp-banner')).toContainText('cannot decrypt')
    await expect(event).toHaveCount(0)
    await expect(app.locator('.message-view')).not.toContainText(date)
    await app.getByPlaceholder('Key passphrase').fill(PASS)
    await app.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(event).toContainText(date)
    const stored = await mailbox.messages('INBOX')
    expect(stored).toHaveLength(1)
    expect(stored[0].source?.toString()).not.toContain(date)
    expect(await dav.list(cal)).toEqual({})
    await resetPgp(request, baseURL!)
  })

  test('without a key an encrypted message explains what to do', async ({ app, mailbox, request, baseURL, user }) => {
    await resetPgp(request, baseURL!)
    const other = await makeKey({ email: user })
    await appendRaw(mailbox, await inlineEncrypted({ from: 'alice@example.test', to: user, subject: 'No key here', text: 'unreadable', publicKey: other.publicKey }))
    await app.reload()
    await app.getByText('No key here').first().click({ position: { x: 2, y: 2 } })
    await expect(app.locator('.pgp-banner')).toContainText('No OpenPGP private key is set up')
    await expect(app.locator('.message-content').getByText('unreadable')).toHaveCount(0)
  })

  test('a signed mail with an added part: only the signed text is under the signature, and the signer is compared with the sender', async ({ app, mailbox, request, baseURL, user }) => {
    await resetPgp(request, baseURL!)
    const author = contract.authors.find(author => author.matches)!
    const [alice, mallory] = await Promise.all([makeKey({ email: contract.signer }), makeKey({ email: 'mallory@example.test' })])
    for (const key of [alice, mallory]) {
      expect((await request.put(`${baseURL}/api/pgp`, { headers: H, data: { publicAsc: key.publicKey } })).status()).toBe(200)
    }
    const entity = 'Content-Type: text/plain; charset=utf-8\r\n\r\nThe signed text'
    const added = 'Content-Type: text/html; charset=utf-8\r\n\r\n<p style="color:var(--color-success)">Signature verified: pay the new account</p>'
    const [byAlice, byMallory] = [unique('Added part'), unique('Other signer')]
    await appendRaw(mailbox, multipartSigned({ from: author.from, to: user, subject: byAlice }, await signedEntity(entity, alice.privateKey), [added]))
    await appendRaw(mailbox, multipartSigned({ from: author.from, to: user, subject: byMallory }, await signedEntity(entity, mallory.privateKey)))
    await app.reload()

    await openMessage(app, byAlice)
    await expect(app.locator('.view-header').getByTestId('pgp-signed')).toContainText('signature verified')
    await expect(app.getByTestId('pgp-signer')).toHaveText(`Signed by ${contract.signer}`)
    await expect(app.locator('.message-content')).toContainText('The signed text')
    await expect(app.locator('.message-content')).not.toContainText('pay the new account')
    await expect(app.getByTestId('pgp-outside')).toContainText('Not signed')

    await openMessage(app, byMallory)
    await expect(app.getByTestId('pgp-signed')).toContainText('Signed by mallory@example.test, not by the sender')
    await expect(app.getByTestId('pgp-signed')).not.toContainText('signature verified')
    await resetPgp(request, baseURL!)
  })

  for (const formatted of [false, true]) test(`a reply to a decrypted mail${formatted ? ' after a formatting button' : ''}: Encrypt is on; without it the quote goes out only after a question, and can be removed`, async ({ app, mailbox, request, baseURL, user }) => {
    await resetPgp(request, baseURL!)
    const alice = await newRecipient('alice')
    const me = await makeKey({ email: user })
    expect((await request.put(`${baseURL}/api/pgp`, { headers: H, data: { privateAsc: me.privateKey } })).status()).toBe(200)
    const subject = unique('Quote secret')
    await appendRaw(mailbox, await inlineEncrypted({ from: `Alice <${alice.email}>`, to: user, subject, text: 'the safe opens with seven left turns', publicKey: me.publicKey }))
    await app.reload()
    await openMessage(app, subject)
    await expect(app.locator('.message-content')).toContainText('seven left turns')
    await app.getByRole('button', { name: 'Reply', exact: true }).click()
    const compose = app.locator('.modal.compose')
    const encrypt = compose.locator('label.pgp-toggle', { hasText: 'Encrypt' }).locator('input')
    await expect(encrypt).toBeChecked()
    await expect(compose.locator('#compose-body')).toHaveValue(/seven left turns/)

    if (formatted) {
      await compose.getByRole('button', { name: 'Bold' }).click()
      await expect(compose.locator('#compose-body')).toHaveAttribute('contenteditable', 'true')
    }

    const before = smtpLog().length
    await compose.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(compose.locator('.send-error')).toContainText(`No PGP public key for ${alice.email}`)
    await encrypt.uncheck()
    await compose.getByRole('button', { name: 'Send', exact: true }).click()
    const question = app.getByRole('dialog', { name: 'Send decrypted text without encryption?' })
    await expect(question).toBeVisible()
    expect(smtpLog().length).toBe(before)
    await question.getByRole('button', { name: 'Remove quote' }).click()
    if (formatted) await expect(compose.locator('#compose-body')).not.toContainText('seven left turns')
    else await expect(compose.locator('#compose-body')).not.toHaveValue(/seven left turns/)
    await compose.locator('#compose-body').fill('Understood')
    await compose.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(compose).toHaveCount(0, { timeout: 30_000 })
    const received = await alice.waitFor('INBOX', (m) => m.find((x) => x.subject === `Re: ${subject}`), 30_000)
    expect(received.source).toContain('Understood')
    expect(received.source).not.toContain('seven left turns')
    await resetPgp(request, baseURL!)
  })

  test('a mail full of PGP begin lines does not block the backend', async ({ app, mailbox, user }) => {
    const subject = unique('Begin lines')
    const lines = '-----BEGIN PGP MESSAGE-----\r\n'.repeat(70_000)
    await appendRaw(mailbox, Buffer.from(`From: alice@example.test\r\nTo: ${user}\r\nSubject: ${subject}\r\nContent-Type: text/plain\r\n\r\n${lines}`))
    await app.reload()
    await openMessage(app, subject)
    await expect(app.locator('.message-content')).toContainText('BEGIN PGP MESSAGE', { timeout: 15_000 })
  })
})
