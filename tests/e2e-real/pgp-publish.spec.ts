import fs from 'node:fs'
import http from 'node:http'
import type { APIRequestContext, Page } from '@playwright/test'
import * as openpgp from 'openpgp'
import { test, expect, TOKEN } from './fixtures'
import { keyLookupPort } from './stateDir'
import { openPreferences } from './helpers-actions'

const PASS = 'lange Passphrase'
const NEW_PASS = 'neue Passphrase'

const asked: { url: string, body: { keytext?: string, token?: string, addresses?: string[] } }[] = []
let server: http.Server

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      if (req.method !== 'POST') { res.writeHead(404).end(); return }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      asked.push({ url: req.url ?? '', body })
      void (async () => {
        if (req.url === '/upload') {
          const key = await openpgp.readKey({ armoredKey: body.keytext })
          const status = Object.fromEntries(key.users.map((u) => [u.userID?.email ?? '', 'unpublished']))
          res.end(JSON.stringify({ key_fpr: key.getFingerprint().toUpperCase(), token: 'tok-e2e', status }))
          return
        }
        const first = asked.find((a) => a.url === '/upload')?.body.keytext ?? ''
        const key = await openpgp.readKey({ armoredKey: first })
        res.end(JSON.stringify({ key_fpr: key.getFingerprint().toUpperCase(), token: body.token, status: Object.fromEntries((body.addresses as string[]).map((a) => [a, 'pending'])) }))
      })()
    })
  })
  await new Promise<void>((resolve) => server.listen(keyLookupPort(), '127.0.0.1', resolve))
})

test.afterAll(async () => { await new Promise((resolve) => server.close(resolve)) })

async function keysOnServer(request: APIRequestContext, baseURL: string, account: string) {
  const status = await (await request.get(`${baseURL}/api/pgp/status`, { headers: { 'x-leoposta-token': TOKEN, 'x-account': account } })).json()
  return status.keys as { fingerprint: string, hasPassphrase: boolean }[]
}

async function createKey(app: Page) {
  await openPreferences(app, 'Accounts')
  await app.getByLabel('New passphrase', { exact: true }).fill(PASS)
  await app.getByLabel('Repeat passphrase', { exact: true }).fill(PASS)
  await app.getByRole('button', { name: 'Create key' }).click()
  await expect(app.getByTestId('pgp-own-key')).toHaveCount(1)
}

test('a key is uploaded only after a yes, and its directory files can be saved', async ({ app, user, desktop }) => {
  asked.length = 0
  await createKey(app)
  await app.getByRole('button', { name: 'Publish…' }).click()
  const panel = app.getByTestId('pgp-publish')
  await expect(panel).toContainText('/.well-known/openpgpkey/hu/')

  let question = ''
  app.once('dialog', (d) => { question = d.message(); void d.dismiss() })
  await panel.getByRole('button', { name: 'Upload public key…' }).click()
  expect(question).toContain('cannot be fully undone')
  expect(asked).toEqual([])

  app.once('dialog', (d) => d.accept())
  await panel.getByRole('button', { name: 'Upload public key…' }).click()
  await expect(panel).toContainText(`${user}: not searchable by this address`)
  expect(asked[0].body.keytext).toContain('BEGIN PGP PUBLIC KEY BLOCK')
  expect(asked[0].body.keytext).not.toContain('PRIVATE')

  app.once('dialog', (d) => d.accept())
  await panel.getByRole('button', { name: `Send confirmation mail to ${user}` }).click()
  await expect(panel).toContainText('open the link in the mail')
  expect(asked[1]).toEqual({ url: '/request-verify', body: { token: 'tok-e2e', addresses: [user] } })

  if (!desktop) {
    const download = app.waitForEvent('download')
    await panel.getByRole('button', { name: 'Save key file' }).click()
    const key = await openpgp.readKey({ binaryKey: new Uint8Array(fs.readFileSync(await (await download).path())) })
    expect(key.isPrivate()).toBe(false)
    expect(key.users.map((u) => u.userID?.email)).toEqual([user])
    const policy = app.waitForEvent('download')
    await panel.getByRole('button', { name: 'Save policy file' }).click()
    expect((await policy).suggestedFilename()).toBe('policy')
  }
})

test('a removed key comes back with the recovery file and phrase, and is not replaced unasked', async ({ app, user, desktop, request, baseURL }) => {
  await createKey(app)
  const [{ fingerprint }] = await keysOnServer(request, baseURL!, user)

  await app.getByRole('button', { name: 'Recovery file…', exact: true }).click()
  const recovery = app.getByTestId('pgp-recovery')
  await recovery.getByLabel('Passphrase of this key').fill(PASS)
  const answered = app.waitForResponse((r) => r.url().endsWith('/recovery'))
  await recovery.getByRole('button', { name: 'Create recovery file' }).click()
  const { file } = await (await answered).json() as { file: string }
  const phrase = (await recovery.getByTestId('recovery-phrase').innerText()).trim()
  if (!desktop) {
    const download = app.waitForEvent('download')
    await recovery.getByRole('button', { name: 'Save recovery file' }).click()
    expect(fs.readFileSync(await (await download).path(), 'utf8')).toBe(file)
  }
  await recovery.getByRole('button', { name: 'Done' }).click()
  await expect(app.getByText(phrase)).toHaveCount(0)

  app.once('dialog', (d) => d.accept())
  await app.getByRole('button', { name: /^Remove key / }).click()
  await expect(app.getByTestId('pgp-own-key')).toHaveCount(0)
  expect(await keysOnServer(request, baseURL!, user)).toEqual([])

  const restore = async () => {
    await app.getByRole('button', { name: 'Restore from a recovery file…' }).click()
    await app.getByLabel('Recovery file', { exact: true }).setInputFiles({ name: 'recovery-key.asc', mimeType: 'application/pgp-encrypted', buffer: Buffer.from(file) })
    await app.getByLabel('Recovery phrase', { exact: true }).fill(phrase)
    await app.getByLabel('Passphrase for the restored key', { exact: true }).fill(NEW_PASS)
    await app.getByLabel('Repeat the passphrase for the restored key', { exact: true }).fill(NEW_PASS)
    await app.getByRole('button', { name: 'Restore key' }).click()
  }
  await restore()
  await expect(app.getByTestId('pgp-own-key')).toHaveCount(1)
  await expect(app.getByText('PGP key restored')).toBeVisible()
  expect((await keysOnServer(request, baseURL!, user)).map((k) => [k.fingerprint, k.hasPassphrase])).toEqual([[fingerprint, true]])

  let question = ''
  app.once('dialog', (d) => { question = d.message(); void d.dismiss() })
  await restore()
  await expect(app.getByRole('button', { name: 'Restore key' })).toBeEnabled()
  expect(question).toContain('Replace it')
  expect(await keysOnServer(request, baseURL!, user)).toHaveLength(1)
})
