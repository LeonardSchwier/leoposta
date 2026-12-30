import { execFileSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import * as openpgp from 'openpgp'
import { test, expect, TOKEN } from './fixtures'
import { openPreferences } from './helpers-actions'
import { makeKey, inlineEncrypted } from '../../server/fixtures/pgpMail.js'
import type { APIRequestContext, Page } from '@playwright/test'
import { dataDir as projectDataDir } from './stateDir'

const H = { 'x-leoposta-token': TOKEN }
const PASS_A = 'erste Passphrase'
const PASS_B = 'zweite Passphrase'
type MB = { with: <T>(fn: (c: import('imapflow').ImapFlow) => Promise<T>) => Promise<T> }

const appendRaw = (mailbox: MB, raw: Buffer) => mailbox.with(async (c) => { await c.append('INBOX', raw, [], new Date()) })
const openMail = (app: Page, subject: string) => app.getByText(subject).first().click({ position: { x: 2, y: 2 } })
const keysOnServer = async (request: APIRequestContext, baseURL: string) =>
  ((await (await request.get(`${baseURL}/api/pgp/status`, { headers: H })).json()).keys || []) as { fingerprint: string, isDefault: boolean }[]
async function resetPgp(request: APIRequestContext, baseURL: string) {
  await request.delete(`${baseURL}/api/pgp`, { headers: H })
  await request.delete(`${baseURL}/api/pgp/publics`, { headers: H })
}
async function bothInOneBlock(a: string, b: string) {
  const [ka, kb] = await Promise.all([openpgp.readPrivateKey({ armoredKey: a }), openpgp.readPrivateKey({ armoredKey: b })])
  return openpgp.armor(openpgp.enums.armor.privateKey, new Uint8Array([...ka.write(), ...kb.write()]))
}
const fpOf = async (armored: string) => (await openpgp.readKey({ armoredKey: armored })).getFingerprint().toUpperCase()

test.describe('several private keys', () => {
  test.use({ allowApiErrors: [[/POST \/api\/pgp\/unlock -> 401/, /status of 401/], { scope: 'test' }] })
  test('a two-key export is kept whole; each key opens its mail; default and remove act on the server', async ({ app, mailbox, request, baseURL, user }) => {
    test.setTimeout(90_000)
    await resetPgp(request, baseURL!)
    const [a, b] = await Promise.all([makeKey({ email: user, passphrase: PASS_A }), makeKey({ email: user, passphrase: PASS_B })])
    await appendRaw(mailbox, await inlineEncrypted({ from: 'Max <max@example.test>', to: user, subject: 'For key B', text: 'Inhalt für B ✓', publicKey: b.publicKey }))
    await appendRaw(mailbox, await inlineEncrypted({ from: 'Max <max@example.test>', to: user, subject: 'For key A', text: 'Inhalt für A ✓', publicKey: a.publicKey }))
    await app.reload()

    await openPreferences(app)
    await app.locator('#pgp-private').scrollIntoViewIfNeeded()
    await app.locator('#pgp-private').fill(await bothInOneBlock(a.privateKey, b.privateKey))
    await app.locator('#pgp-passphrase').fill(PASS_B)
    await app.getByRole('button', { name: /Save PGP|Save key/i }).click()
    await expect(app.locator('.pgp-ok')).toContainText('2 private keys')
    await expect(app.getByTestId('pgp-own-key')).toHaveCount(2)
    await expect(app.getByTestId('pgp-own-key').first()).toContainText('Default for signing')
    expect((await keysOnServer(request, baseURL!)).map((k) => k.fingerprint)).toEqual([await fpOf(a.publicKey), await fpOf(b.publicKey)])
    await app.getByRole('button', { name: 'Close preferences' }).click()

    await openMail(app, 'For key B')
    await expect(app.locator('.message-content').getByText('Inhalt für B ✓')).toBeVisible()
    await openMail(app, 'For key A')
    await expect(app.locator('.pgp-banner')).toContainText('cannot decrypt')
    await app.getByPlaceholder('Key passphrase').fill('falsch')
    await app.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(app.locator('.pgp-unlock-err')).toContainText('Wrong passphrase')
    await app.getByPlaceholder('Key passphrase').fill(PASS_A)
    await app.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(app.locator('.message-content').getByText('Inhalt für A ✓')).toBeVisible()

    await openPreferences(app)
    const rowB = app.getByTestId('pgp-own-key').nth(1)
    await rowB.getByRole('button', { name: 'Make default' }).click()
    await expect(app.getByTestId('pgp-own-key').first()).toContainText(await (async () => (await fpOf(b.publicKey)).slice(-16))())
    expect((await keysOnServer(request, baseURL!))[0].fingerprint).toBe(await fpOf(b.publicKey))
    app.once('dialog', (d) => d.accept())
    await app.getByTestId('pgp-own-key').nth(1).getByRole('button', { name: /^Remove key / }).click()
    await expect(app.getByTestId('pgp-own-key')).toHaveCount(1)
    expect((await keysOnServer(request, baseURL!)).map((k) => k.fingerprint)).toEqual([await fpOf(b.publicKey)])
    await resetPgp(request, baseURL!)
  })

  test('mail for a key that is set up nowhere names that key', async ({ app, mailbox, request, baseURL, user }) => {
    await resetPgp(request, baseURL!)
    const [mine, other] = await Promise.all([makeKey({ email: user }), makeKey({ email: 'someone@example.test' })])
    expect((await request.put(`${baseURL}/api/pgp`, { headers: H, data: { privateAsc: mine.privateKey } })).status()).toBe(200)
    await appendRaw(mailbox, await inlineEncrypted({ from: 'Max <max@example.test>', to: user, subject: 'Not my key', text: 'x', publicKey: other.publicKey }))
    await app.reload()
    await openMail(app, 'Not my key')
    const encId = (await (await openpgp.readKey({ armoredKey: other.publicKey })).getEncryptionKey()).getKeyID().toHex().toUpperCase()
    await expect(app.locator('.pgp-banner')).toContainText(`not set up in Leoposta (key ID ${encId})`)
    await resetPgp(request, baseURL!)
  })
})

test.describe('GnuPG keys of this computer', () => {
  let home = ''
  const gpg = (...args: string[]) => execFileSync('gpg', ['--homedir', home, '--batch', '--yes', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  test.afterEach(() => { if (home) { try { execFileSync('gpgconf', ['--homedir', home, '--kill', 'all']) } catch { } } })

  test('mail only GnuPG can open asks once, then GnuPG decrypts it and the next one without asking', async ({ app, mailbox, request, baseURL, user }, info) => {
    test.setTimeout(90_000)
    home = path.resolve(projectDataDir(info.project.name), 'gnupg')
    gpg('--passphrase', '', '--quick-gen-key', `Erika Muster <${user}>`, 'ed25519', 'cert,sign', 'never')
    const fpr = /^fpr:+([0-9A-F]{40}):/m.exec(gpg('--list-secret-keys', '--with-colons'))![1]
    gpg('--passphrase', '', '--quick-add-key', fpr, 'cv25519', 'encr', 'never')
    const publicKey = gpg('--armor', '--export', fpr)
    await resetPgp(request, baseURL!)
    expect((await (await request.get(`${baseURL}/api/pgp/gnupg`, { headers: H })).json()).enabled).toBeNull()

    await appendRaw(mailbox, await inlineEncrypted({ from: 'Max <max@example.test>', to: user, subject: 'GnuPG only one', text: 'Von GnuPG entschlüsselt ✓', publicKey }))
    await appendRaw(mailbox, await inlineEncrypted({ from: 'Max <max@example.test>', to: user, subject: 'GnuPG only two', text: 'Zweite ohne Rückfrage ✓', publicKey }))
    await app.reload()

    await openMail(app, 'GnuPG only one')
    const consent = app.getByTestId('gnupg-consent')
    await expect(consent).toContainText('which GnuPG on this computer holds')
    await consent.getByRole('button', { name: 'Use GnuPG keys' }).click()
    await expect(app.locator('.message-content').getByText('Von GnuPG entschlüsselt ✓')).toBeVisible()
    await expect(app.locator('.pgp-banner')).toContainText('decrypted below by GnuPG')
    expect((await (await request.get(`${baseURL}/api/pgp/gnupg`, { headers: H })).json()).enabled).toBe(true)

    await openMail(app, 'GnuPG only two')
    await expect(app.locator('.message-content').getByText('Zweite ohne Rückfrage ✓')).toBeVisible()
    await expect(app.getByTestId('gnupg-consent')).toHaveCount(0)

    await test.step('the final signer address in a GnuPG user ID determines the signature badge', async () => {
      const sender = 'max@example.test'
      const other = 'erika@example.test'
      gpg('--passphrase', '', '--allow-freeform-uid', '--quick-add-uid', fpr, 'Max (work: mail) <erika@example.test>> <Max@Example.test>')
      gpg('--passphrase', '', '--allow-freeform-uid', '--quick-add-uid', fpr, 'Max <erika@example.test> Team')
      const file = path.join(home, 'signed.txt')
      fs.writeFileSync(file, 'Signed order')
      const text = gpg('--trust-model', 'always', '--armor', '--sign', '--encrypt', '--local-user', fpr, '--recipient', fpr, '--output', '-', file)
      await mailbox.seed('INBOX', [
        { from: sender, to: user, subject: 'Signed by Max', text },
        { from: other, to: user, subject: 'Other sender', text }
      ])
      await app.reload()
      for (const subject of ['Signed by Max', 'Other sender']) {
        const response = app.waitForResponse(r => /\/api\/message\/\d+\?/.test(r.url()) && r.request().method() === 'GET')
        await openMail(app, subject)
        const message = await (await response).json()
        expect(message.subject).toBe(subject)
        expect(message.pgp).toMatchObject({ via: 'gnupg', decrypted: true, signed: true, verified: true })
        expect(message.pgp.signerAddresses.sort()).toEqual([sender, user].sort())
        await expect(app.locator('.message-content').getByText('Signed order')).toBeVisible()
        const badge = app.locator('.view-header .pgp-chip')
        if (subject === 'Signed by Max') {
          await expect(badge).toContainText('signature verified')
          await expect(app.getByTestId('pgp-signer')).toHaveText('Signed by ' + sender)
        } else {
          await expect(badge).toContainText('not by the sender')
          await expect(badge).not.toContainText('signature verified')
        }
      }
    })

    await openPreferences(app)
    const toggle = app.getByTestId('pgp-gnupg').getByRole('checkbox')
    await expect(toggle).toBeChecked()
    await toggle.uncheck()
    await expect.poll(async () => (await (await request.get(`${baseURL}/api/pgp/gnupg`, { headers: H })).json()).enabled).toBe(false)
  })
})
