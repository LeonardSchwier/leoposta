import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, Mailbox, uniqueUser, accountBody, smtpLog, TOKEN, IMAP_PORT, SMTP_PORT, PASSWORD, DAV_PORT } from './fixtures'
import { flagsOf, openPreferences, openRow, row } from './helpers-actions'
import { withImapTls } from './imap-tls-fixture'
import { stackId } from './stateDir'
import type { APIRequestContext, Page } from '@playwright/test'

const H = { 'x-leoposta-token': TOKEN }

async function clearAccounts(request: APIRequestContext, baseURL: string) {
  const list = await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()
  for (const a of list) await request.delete(`${baseURL}/api/accounts/${encodeURIComponent(a.email)}`, { headers: H })
}

async function newMailbox(prefix: string): Promise<Mailbox> {
  const mb = new Mailbox(uniqueUser(prefix))
  await mb.with(async () => {})
  return mb
}

async function fillAccountForm(page: Page, email: string, password: string, name = 'Test Person') {
  await page.locator('#acct-name').fill(name)
  await page.locator('#acct-email').fill(email)
  await page.locator('#imap-host').fill('127.0.0.1')
  await page.locator('#imap-port').fill(String(IMAP_PORT))
  await page.getByLabel('IMAP SSL/TLS').uncheck()
  await page.locator('#smtp-host').fill('127.0.0.1')
  await page.locator('#smtp-port').fill(String(SMTP_PORT))
  await page.getByLabel('SMTP SSL/TLS').uncheck()
  await page.locator('#dav-url').fill(`http://127.0.0.1:${DAV_PORT}/${encodeURIComponent(email)}/`)
  await page.locator('#acct-pass').fill(password)
}

test.describe('accounts', () => {
  test('first run: no account -> guided empty state without failing API calls; add the account through Settings', async ({ page, request, baseURL }) => {
    await clearAccounts(request, baseURL!)
    const mb = await newMailbox('first')
    await mb.seed('INBOX', [{ subject: 'Welcome aboard', text: 'first mail' }])

    await page.goto('/')
    await expect(page.getByTestId('first-run')).toBeVisible()
    await expect(page.getByTestId('first-run')).toContainText('No mail account is set up yet')

    await page.getByRole('button', { name: 'Set up an account' }).click()
    await fillAccountForm(page, mb.email, PASSWORD, 'First Person')
    await page.getByLabel('Catch-all domains').fill('first.test\n@Second.Test\nFIRST.TEST')
    await page.locator('#sig-text').fill('Cheers\nFirst')
    await page.getByLabel('Append signature').check()
    await page.getByRole('button', { name: 'Add Account', exact: true }).click()

    await expect(page.locator('.settings-modal')).toHaveCount(0)
    await expect(page.getByTestId('first-run')).toHaveCount(0)
    await expect(page.getByText('Welcome aboard').first()).toBeVisible()

    const list = await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ email: mb.email, name: 'First Person', imapPort: IMAP_PORT, imapTls: false, smtpPort: SMTP_PORT, smtpTls: false, signature: { enabled: true, text: 'Cheers\nFirst' } })
    expect(list[0].catchAll).toBe('first.test\nsecond.test')
    for (const k of ['imapPass', 'smtpPass', 'davPass', 'password']) expect(list[0]).not.toHaveProperty(k)
    expect(JSON.stringify(list)).not.toContain(`"${PASSWORD}"`)
  })

  test.describe('wrong password', () => {
    test.use({ allowApiErrors: [['POST /api/accounts -> 400', /status of 400/], { scope: 'test' }] })
    test('is a clear error next to Save and nothing is stored', async ({ page, request, baseURL }) => {
      await clearAccounts(request, baseURL!)
      const mb = await newMailbox('wrong')
      await page.goto('/')
      await page.getByRole('button', { name: 'Set up an account' }).click()
      await fillAccountForm(page, mb.email, 'definitely-wrong')
      await page.getByRole('button', { name: 'Add Account', exact: true }).click()
      const err = page.locator('.footer-error')
      await expect(err).toBeVisible()
      await expect(err).toContainText(/IMAP/i)
      await expect(err).toContainText(/password|login|auth/i)
      expect(await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()).toEqual([])
      await page.locator('#acct-pass').fill(PASSWORD)
      await page.getByRole('button', { name: 'Add Account', exact: true }).click()
      await expect(page.locator('.settings-modal')).toHaveCount(0)
      expect(await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()).toHaveLength(1)
    })
  })

  test('edit name, signature (enabled/text/position) and servers persists; delete returns to first run', async ({ app, request, baseURL, user }) => {
    await openPreferences(app)
    await expect(app.locator('.settings-modal')).toBeVisible()
    await expect(app.locator('.settings-modal').getByText('Group messages by thread')).toHaveCount(0)
    await app.getByRole('button', { name: `Edit ${user}` }).click()
    await expect(app.locator('#acct-email')).toHaveValue(user)
    await expect(app.locator('#acct-email')).toBeDisabled()
    await app.locator('#acct-name').fill('Renamed Person')
    await app.getByLabel('Append signature').check()
    await app.locator('#sig-text').fill('-- \nRenamed')
    await app.locator('#sig-pos').selectOption('after_quote')
    await app.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(app.locator('.settings-modal')).toHaveCount(0)

    const [a] = await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()
    expect(a).toMatchObject({ name: 'Renamed Person', signature: { enabled: true, text: '-- \nRenamed', position: 'after_quote' } })

    await app.reload()
    await openPreferences(app)
    await app.getByRole('button', { name: `Edit ${user}` }).click()
    await expect(app.locator('#acct-name')).toHaveValue('Renamed Person')
    await expect(app.locator('#sig-text')).toHaveValue('-- \nRenamed')
    await expect(app.locator('#sig-pos')).toHaveValue('after_quote')
    await expect(app.getByLabel('Append signature')).toBeChecked()

    await app.locator('#dav-url').fill('')
    await app.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(app.locator('.settings-modal')).toHaveCount(0)
    const [b] = await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()
    expect(b.davUrl || '').toBe('')

    await openPreferences(app)
    app.once('dialog', (d) => d.accept())
    await app.getByRole('button', { name: `Remove ${user}` }).click()
    await expect.poll(async () => (await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()).length).toBe(0)
    await app.getByRole('button', { name: 'Close preferences' }).click()
    await expect(app.getByTestId('first-run')).toBeVisible()
    await app.reload()
    await expect(app.getByTestId('first-run')).toBeVisible()
  })

  test('editing keeps a separate SMTP user name; "+ New account" starts without the old signature', async ({ app, request, baseURL, user }) => {
    expect((await request.put(`${baseURL}/api/accounts/${encodeURIComponent(user)}`, { headers: H, data: { smtpUser: 'relay-login', signature: { enabled: true, text: 'Regards', position: 'after_quote' } } })).status()).toBe(200)
    await app.reload()
    await openPreferences(app)
    await app.getByRole('button', { name: `Edit ${user}` }).click()
    await app.getByRole('button', { name: '+ New account' }).click()
    await expect(app.locator('#sig-text')).toHaveValue('')
    await expect(app.getByLabel('Append signature')).not.toBeChecked()
    await app.getByRole('button', { name: `Edit ${user}` }).click()
    await app.locator('#acct-name').fill('Renamed')
    await app.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(app.locator('.settings-modal')).toHaveCount(0)
    const [a] = await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()
    expect(a).toMatchObject({ name: 'Renamed', smtpUser: 'relay-login' })
  })

  test('a rule without a value is not saved; an action type change forgets the old value', async ({ app, request, baseURL }) => {
    expect((await request.put(`${baseURL}/api/rules`, { headers: H, data: { rules: [] } })).status()).toBe(200)
    await openPreferences(app)
    await app.getByRole('tab', { name: 'Rules', exact: true }).click()
    await app.getByRole('button', { name: '+ Add rule' }).click()
    await app.getByRole('button', { name: 'Save rules' }).click()
    await expect(app.getByText('enter a value for every condition')).toBeVisible()
    await app.getByLabel('Condition value').fill('acme.test')
    await app.getByRole('tab', { name: 'General', exact: true }).click()
    await app.getByRole('tab', { name: 'Rules', exact: true }).click()
    await expect(app.getByLabel('Condition value')).toHaveValue('acme.test')
    await app.getByLabel('Rule action').selectOption('label')
    await app.getByLabel('Label', { exact: true }).fill('Work')
    await app.getByLabel('Rule action').selectOption('move')
    await app.getByRole('button', { name: 'Save rules' }).click()
    await expect(app.getByText('choose the folder to move to')).toBeVisible()
    expect((await (await request.get(`${baseURL}/api/rules`, { headers: H })).json()).rules).toEqual([])
  })

  test('two accounts: switch between them, each shows its own mail, Send uses the selected From', async ({ app, mailbox, request, baseURL }) => {
    const second = await newMailbox('second')
    await mailbox.seed('INBOX', [{ subject: 'Only in the first mailbox' }])
    await second.seed('INBOX', [{ subject: 'Only in the second mailbox' }])
    const r = await request.post(`${baseURL}/api/accounts`, { headers: H, data: accountBody(second.email, { name: 'Second Person' }) })
    expect(r.status()).toBe(200)

    await app.reload()
    await expect(app.getByText('Only in the first mailbox').first()).toBeVisible()
    const switcher = app.getByLabel('Account', { exact: true })
    await expect(switcher).toBeVisible()
    const secondId = (await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()).find((a: { email: string }) => a.email === second.email).id
    await switcher.selectOption(secondId)
    await expect(app.getByText('Only in the second mailbox').first()).toBeVisible()
    await expect(app.getByText('Only in the first mailbox')).toHaveCount(0)

    const before = smtpLog().length
    await app.locator('.compose-btn').click()
    await app.locator('#compose-to').fill('someone@example.test')
    await app.getByPlaceholder('Subject').fill('From the second account')
    await app.getByPlaceholder('Write your message...').fill('hello')
    await app.getByRole('button', { name: 'Send', exact: true }).click()
    await expect.poll(() => smtpLog().slice(before).find((m) => m.raw.includes('From the second account'))?.from, { timeout: 20_000 }).toBe(second.email)
    const sent = smtpLog().slice(before).find((m) => m.raw.includes('From the second account'))!
    expect(sent.raw).toMatch(/^From: .*Second Person.*<[^>]*second/m)

    const firstId = (await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()).find((a: { email: string }) => a.email === mailbox.email).id
    await switcher.selectOption(firstId)
    await expect(app.getByText('Only in the first mailbox').first()).toBeVisible()
    await expect(app.getByText('Only in the second mailbox')).toHaveCount(0)
  })

  test('the chosen account is still active after a reload, also without localStorage (desktop: new origin per launch); a removed one falls back to the first', async ({ app, mailbox, request, baseURL }) => {
    const second = await newMailbox('second')
    await mailbox.seed('INBOX', [{ subject: 'Only in the first mailbox' }])
    await second.seed('INBOX', [{ subject: 'Only in the second mailbox' }])
    expect((await request.post(`${baseURL}/api/accounts`, { headers: H, data: accountBody(second.email) })).status()).toBe(200)
    const ids = await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json() as { id: string, email: string }[]
    const secondId = ids.find((a) => a.email === second.email)!.id

    await app.reload()
    await expect(app.getByText('Only in the first mailbox').first()).toBeVisible()
    const switcher = app.getByLabel('Account', { exact: true })
    await switcher.selectOption(secondId)
    await expect(app.getByText('Only in the second mailbox').first()).toBeVisible()
    await expect.poll(async () => (await (await request.get(`${baseURL}/api/active-account`, { headers: H })).json()).email).toBe(second.email)

    await app.reload()
    await expect(switcher).toHaveValue(secondId)
    await expect(app.getByText('Only in the second mailbox').first()).toBeVisible()
    await expect(app.getByText('Only in the first mailbox')).toHaveCount(0)

    await app.evaluate(() => localStorage.clear())
    await app.reload()
    await expect(switcher).toHaveValue(secondId)
    await expect(app.getByText('Only in the second mailbox').first()).toBeVisible()

    await app.goto('about:blank')
    await request.delete(`${baseURL}/api/accounts/${encodeURIComponent(second.email)}`, { headers: H })
    await app.goto('/')
    await expect(app.getByText('Only in the first mailbox').first()).toBeVisible()
    await expect(app.getByText('Only in the second mailbox')).toHaveCount(0)
  })
})

test.describe('persistence', () => {
  const PORT = 13205 + 10 * stackId()

  async function stop(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM') {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    child.kill(signal)
    await exited
  }

  async function dispose(dir: string, child?: ChildProcess) {
    try {
      if (child) await stop(child)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  async function startServer(dataDir: string, out: string[], tls?: { certificate: string, desktop: boolean }): Promise<ChildProcess> {
    const busy = await fetch(`http://127.0.0.1:${PORT}/api/health`).then(() => true, () => false)
    if (busy) throw new Error(`port ${PORT} is already in use by another server; stop it first`)
    const child = spawn(process.execPath, ['server/index.js'], {
      env: {
        ...process.env, PORT: String(PORT), HOST: '127.0.0.1', LEOPOSTA_TOKEN: TOKEN,
        LEOPOSTA_DATA_DIR: dataDir, LEOPOSTA_DIST_DIR: tls?.desktop ? 'dist-e2e-desktop' : 'dist-e2e',
        ALLOWED_ORIGINS: `http://127.0.0.1:${PORT}`, LEOPOSTA_GOA: 'off', LEOPOSTA_KEYRING: 'off',
        ...(tls ? { NODE_EXTRA_CA_CERTS: tls.certificate } : {})
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    child.stdout!.on('data', (d) => out.push(String(d)))
    child.stderr!.on('data', (d) => out.push(String(d)))
    const healthy = async () => {
      try { return (await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok } catch { return false }
    }
    try {
      await expect.poll(healthy, { timeout: 20_000, intervals: [200] }).toBe(true)
    } catch {
      await stop(child, 'SIGKILL')
      throw new Error('Isolated account server did not start on port ' + PORT)
    }
    return child
  }

  test('a trusted IMAP IP certificate works in setup and when reading new mail', async ({ page, desktop, mailbox, request, baseURL }) => {
    const subject = 'Open after verification'
    await mailbox.seed('INBOX', [{ subject, text: 'Delivered to the configured endpoint' }])
    const [original] = await mailbox.messages('INBOX')
    await withImapTls(IMAP_PORT, async endpoint => {
      const accounts = baseURL + '/api/accounts'
      const before = await (await request.get(accounts, { headers: H })).json()
      const rejected = await request.post(accounts, {
        headers: H, data: accountBody(mailbox.email, { imapPort: endpoint.port, imapTls: true, verify: true })
      })
      expect(rejected.status()).toBe(400)
      expect(await rejected.json()).toMatchObject({
        field: 'imap', code: 'verify_failed', error: expect.stringMatching(/certificate/i)
      })
      expect(await (await request.get(accounts, { headers: H })).json()).toEqual(before)
      expect(endpoint.connections()).toBe(0)
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-e2e-imap-'))
      const origin = 'http://127.0.0.1:' + PORT
      let server: ChildProcess | undefined
      try {
        server = await startServer(dir, [], { certificate: endpoint.certificate, desktop })
        if (!desktop) {
          expect((await page.request.post(origin + '/api/session', { headers: H })).status()).toBe(200)
        }
        await page.goto(origin)
        await page.getByRole('button', { name: 'Set up an account' }).click()
        await fillAccountForm(page, mailbox.email, PASSWORD)
        await page.locator('#imap-port').fill(String(endpoint.port))
        await page.getByLabel('IMAP SSL/TLS').check()
        await page.getByRole('button', { name: 'Add Account', exact: true }).click()
        await expect(page.locator('.settings-modal')).toHaveCount(0)
        await expect(row(page, subject)).toBeVisible()
        expect(endpoint.connections()).toBeGreaterThanOrEqual(2)
        expect(await flagsOf(mailbox, 'INBOX', subject)).not.toContain('\\Seen')
        await openRow(page, subject)
        await expect.poll(() => flagsOf(mailbox, 'INBOX', subject)).toContain('\\Seen')
        const stored = await mailbox.messages('INBOX')
        expect(stored).toHaveLength(1)
        expect(stored[0].uid).toBe(original.uid)
        expect(stored[0].source).toBe(original.source)
        await page.goto('about:blank')
      } finally {
        await dispose(dir, server)
      }
    })
  })

  test('accounts survive a server restart; the file lives in LEOPOSTA_DATA_DIR (0600); passwords never reach the log', async () => {
    const mb = await newMailbox('persist')
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-e2e-persist-'))
    const out: string[] = []
    const secret = 'Wr0ng-S3cret-' + Date.now()
    let srv: ChildProcess | undefined
    try {
      srv = await startServer(dataDir, out)
      const api = (p: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${PORT}${p}`, { ...init, headers: { ...H, 'content-type': 'application/json' } })
      const bad = await api('/api/accounts', { method: 'POST', body: JSON.stringify({ ...accountBody(mb.email, { imapPass: secret, smtpPass: secret }), verify: true }) })
      expect(bad.status).toBe(400)
      expect(fs.existsSync(path.join(dataDir, 'accounts.json')) ? JSON.parse(fs.readFileSync(path.join(dataDir, 'accounts.json'), 'utf8')) : []).toEqual([])
      const ok = await api('/api/accounts', { method: 'POST', body: JSON.stringify({ ...accountBody(mb.email, { name: 'Persisted', signature: { enabled: true, text: 'Sig', position: 'standard' } }), verify: true }) })
      expect(ok.status).toBe(200)
      const file = path.join(dataDir, 'accounts.json')
      expect(fs.existsSync(file)).toBe(true)
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
      expect((await api('/api/folders')).status).toBe(200)

      await stop(srv)
      srv = await startServer(dataDir, out)
      const list = await (await api('/api/accounts')).json()
      expect(list).toHaveLength(1)
      expect(list[0]).toMatchObject({ email: mb.email, name: 'Persisted', signature: { enabled: true, text: 'Sig' } })
      expect(list[0]).not.toHaveProperty('imapPass')
      expect((await api('/api/folders')).status).toBe(200)

      const log = out.join('')
      expect(log).not.toContain(secret)
      expect(log).not.toMatch(new RegExp(`(?:pass(?:word)?["':= ]+)${PASSWORD}\\b`, 'i'))
    } finally {
      await dispose(dataDir, srv)
    }
  })
})

test('a calendar server without encryption is saved only after a question, and the question comes once', async ({ app, user, request, baseURL }) => {
  const url = `http://0.0.0.0:${DAV_PORT}/${encodeURIComponent(user)}/`
  const saved = async () => (await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json())[0].davUrl
  const before = await saved()
  const dialog = app.getByRole('dialog', { name: 'Connect without encryption?' })
  const edit = async () => {
    await openPreferences(app)
    await app.getByRole('button', { name: `Edit ${user}` }).click()
  }
  await edit()
  await app.locator('#dav-url').fill(url)
  await expect(app.locator('#dav-plain')).toBeVisible()
  await app.locator('.modal-footer .btn-primary').click()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  expect(await saved()).toBe(before)
  await app.locator('.modal-footer .btn-primary').click()
  await dialog.getByRole('button', { name: 'Save Anyway' }).click()
  await expect(app.locator('.settings-modal')).toHaveCount(0)
  expect(await saved()).toBe(url)
  await edit()
  await app.locator('.modal-footer .btn-primary').click()
  await expect(app.locator('.settings-modal')).toHaveCount(0)
  await expect(dialog).toHaveCount(0)
})
