import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test, expect, TOKEN, accountBody } from './fixtures'
import { openPreferences } from './helpers-actions'
import { newRecipient, waitParsed } from './helpers-sending'
import { copied, davCopied, offlineStatus } from './helpers-offline'
import { Dav } from './dav'

const SECRET = 'not-a-real-password-42'

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
    s.on('error', reject)
  })
}

test.describe('damaged state file', () => {
  let proc: ChildProcess | null = null
  let dataDir = ''
  async function stop() {
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      const exited = once(proc, 'exit')
      proc.kill()
      await exited
    }
    proc = null
  }
  test.afterEach(async ({ page }) => {
    await page.close()
    await stop()
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true })
  })

  test('a locked account can search and read its copy and resumes queued work after unlocking', async ({ page, desktop, request }) => {
    test.setTimeout(150_000)
    const mailbox = await newRecipient('cached')
    const receiver = await newRecipient('later')
    const dav = new Dav(mailbox.email)
    const book = await dav.mkaddressbook('people', 'People')
    await dav.mkcalendar('personal', 'Personal')
    await mailbox.seed('INBOX', [
      { subject: 'Already copied', text: 'Apricot picking' },
      { subject: 'Other message', text: 'Lunch on Tuesday' }
    ])
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-e2e-cached-'))
    const file = path.join(dataDir, 'accounts.json')
    const account = { id: 'acct-cache', ...accountBody(mailbox.email) }
    fs.writeFileSync(file, JSON.stringify([account]), { mode: 0o600 })
    const headers = { 'x-leoposta-token': TOKEN, 'x-account': mailbox.email }
    const port = await freePort()
    const base = 'http://127.0.0.1:' + port
    const start = async () => {
      proc = spawn(process.execPath, ['server/index.js'], {
        env: {
          ...process.env, PORT: String(port), HOST: '127.0.0.1', LEOPOSTA_TOKEN: TOKEN, LEOPOSTA_DATA_DIR: dataDir,
          LEOPOSTA_DIST_DIR: desktop ? 'dist-e2e-desktop' : 'dist-e2e', ALLOWED_ORIGINS: base,
          LEOPOSTA_GOA: 'off', LEOPOSTA_KEYRING: 'off', LEOPOSTA_OFFLINE: '1'
        },
        stdio: 'ignore'
      })
      await expect.poll(async () => (await fetch(base + '/api/health').catch(() => null))?.status ?? 0, { timeout: 20_000 }).toBe(200)
    }
    await start()
    await copied(request, base, mailbox.email, 2)
    await davCopied(request, base, mailbox.email, { events: 0, contacts: 0 })
    const schedule = await request.post(base + '/api/send', {
      headers, data: { to: [receiver.email], subject: 'Mail for later', body: 'Ready to send', scheduled: new Date(Date.now() + 3600000).toISOString() }
    })
    expect(schedule.status()).toBe(200)
    const pending = async () => (await (await request.get(base + '/api/scheduled', { headers })).json()).messages
    const id = (await pending())[0].id
    const toggle = (action: string) => execFileSync('bash', ['tests/stack/stack.sh', action], { stdio: 'pipe' })
    toggle('stop-dav')
    try {
      const vcf = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:queued', 'FN:Erika Muster', 'N:Muster;Erika;;;', 'END:VCARD', ''].join('\r\n')
      const queued = await request.put(base + '/api/contact', { headers, data: { book, vcf } })
      expect(await queued.json()).toMatchObject({ success: true, queued: true })
      expect((await offlineStatus(request, base, mailbox.email)).changes.pending).toBe(1)
      await stop()
    } finally { toggle('start-dav') }
    const lost = 'enc:v1:00000000:' + Buffer.alloc(40).toString('base64')
    fs.writeFileSync(file, JSON.stringify([{ ...account, imapPass: lost, smtpPass: lost }]), { mode: 0o600 })
    await mailbox.seed('INBOX', [{ subject: 'Only on the server' }])
    await start()
    await page.goto(base + '/')
    const warning = page.getByRole('alert').filter({ hasText: 'stored password' })
    await expect(warning).toContainText(mailbox.email)
    await expect(page.locator('.message-row')).toHaveCount(2)
    await expect(page.locator('.message-row', { hasText: 'Only on the server' })).toHaveCount(0)
    await page.locator('[data-search-input]').fill('apricot')
    await expect(page.locator('.message-row')).toHaveCount(1)
    await page.locator('.message-row', { hasText: 'Already copied' }).click()
    await expect(page.locator('.message-content')).toContainText('Apricot picking')
    expect((await offlineStatus(request, base, mailbox.email)).changes).toMatchObject({ failed: 0, pending: 2 })
    expect(await dav.list(book)).toEqual({})
    const sendNow = () => request.post(base + '/api/scheduled/' + id + '/send-now', { headers })
    expect((await sendNow()).status()).toBe(423)
    expect(await pending()).toMatchObject([{ status: 'pending', attempts: 0 }])
    expect(await receiver.messages('INBOX')).toHaveLength(0)
    await page.locator('[data-search-input]').fill('')
    await openPreferences(page)
    await page.getByRole('button', { name: 'Edit ' + mailbox.email }).click()
    await page.locator('#acct-pass').fill(account.imapPass)
    await page.locator('.modal-footer .btn-primary').click()
    await expect(page.locator('.settings-modal')).toHaveCount(0)
    await expect(warning).toHaveCount(0)
    await expect(page.locator('.message-row', { hasText: 'Only on the server' })).toBeVisible()
    await expect.poll(async () => (await offlineStatus(request, base, mailbox.email)).changes, { timeout: 30_000 }).toMatchObject({ failed: 0, pending: 0 })
    expect(Object.values(await dav.list(book))).toEqual([expect.stringContaining('FN:Erika Muster')])
    expect((await sendNow()).status()).toBe(200)
    expect((await waitParsed(receiver, 'INBOX')).map((m) => m.subject)).toEqual(['Mail for later'])
    expect(await pending()).toMatchObject([{ status: 'sent' }])
  })

  test('the server starts without a damaged accounts.json and the app says where the file was kept', async ({ page, desktop }) => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-e2e-damaged-'))
    fs.writeFileSync(path.join(dataDir, 'accounts.json'), `[{"email":"erika@example.test","imapPass":"${SECRET}"`, { mode: 0o600 })
    const port = await freePort()
    proc = spawn(process.execPath, ['server/index.js'], {
      env: {
        ...process.env, PORT: String(port), HOST: '127.0.0.1', LEOPOSTA_TOKEN: TOKEN, LEOPOSTA_DATA_DIR: dataDir,
        LEOPOSTA_DIST_DIR: desktop ? 'dist-e2e-desktop' : 'dist-e2e', ALLOWED_ORIGINS: `http://127.0.0.1:${port}`, LEOPOSTA_GOA: 'off'
      },
      stdio: 'ignore'
    })
    const base = `http://127.0.0.1:${port}`
    await expect.poll(async () => (await fetch(`${base}/api/health`).catch(() => null))?.status ?? 0, { timeout: 20_000 }).toBe(200)

    const aside = fs.readdirSync(dataDir).filter((n) => n.startsWith('accounts.json.corrupt-'))
    expect(aside).toHaveLength(1)
    expect(fs.readFileSync(path.join(dataDir, aside[0]), 'utf8')).toContain(SECRET)

    await page.goto(base + '/')
    const note = page.getByRole('alert').filter({ hasText: 'account settings could not be read' })
    await expect(note).toBeVisible()
    await expect(note).toContainText(path.join(dataDir, aside[0]))
    await expect(note).not.toContainText(SECRET)
    await expect(page.getByTestId('first-run')).toBeVisible()

    await note.getByRole('button', { name: 'Dismiss the notice about accounts.json' }).click()
    await expect(note).toHaveCount(0)
    await page.reload()
    await expect(page.getByTestId('first-run')).toBeVisible()
    await expect(page.getByRole('alert').filter({ hasText: 'could not be read' })).toHaveCount(0)
  })

  test('a stored password whose key is gone is named, can be typed again and is sealed again', async ({ page, desktop }) => {
    const mailbox = await newRecipient('locked')
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-e2e-locked-'))
    const lost = `enc:v1:00000000:${Buffer.alloc(40).toString('base64')}`
    const file = path.join(dataDir, 'accounts.json')
    fs.writeFileSync(file, JSON.stringify([{ id: 'acct-locked', ...accountBody(mailbox.email), davUrl: undefined, imapPass: lost, smtpPass: lost }]), { mode: 0o600 })
    const port = await freePort()
    proc = spawn(process.execPath, ['server/index.js'], {
      env: {
        ...process.env, PORT: String(port), HOST: '127.0.0.1', LEOPOSTA_TOKEN: TOKEN, LEOPOSTA_DATA_DIR: dataDir,
        LEOPOSTA_DIST_DIR: desktop ? 'dist-e2e-desktop' : 'dist-e2e', ALLOWED_ORIGINS: `http://127.0.0.1:${port}`, LEOPOSTA_GOA: 'off', LEOPOSTA_KEYRING: 'off'
      },
      stdio: 'ignore'
    })
    const base = `http://127.0.0.1:${port}`
    await expect.poll(async () => (await fetch(`${base}/api/health`).catch(() => null))?.status ?? 0, { timeout: 20_000 }).toBe(200)
    await mailbox.seed('INBOX', [{ subject: 'Waiting behind the password' }])

    await page.goto(base + '/')
    const note = page.getByRole('alert').filter({ hasText: 'stored password' })
    await expect(note).toContainText(mailbox.email)
    await openPreferences(page)
    await page.getByRole('button', { name: `Edit ${mailbox.email}` }).click()
    await page.locator('#acct-pass').fill(accountBody(mailbox.email).imapPass)
    await page.locator('.modal-footer .btn-primary').click()
    await expect(page.locator('.settings-modal')).toHaveCount(0)
    await expect(page.locator('.message-row').filter({ hasText: 'Waiting behind the password' })).toBeVisible()
    await expect(note).toHaveCount(0)
    const saved = fs.readFileSync(file, 'utf8')
    expect(saved).not.toContain(`"imapPass": "${lost}"`)
    expect(saved).toMatch(/"imapPass": "enc:v1:(?!00000000)/)
    expect(saved).not.toContain(`"imapPass": "${accountBody(mailbox.email).imapPass}"`)
  })

  test('switching to an account whose password is locked shows nothing of the other one and asks the server nothing', async ({ page, desktop }) => {
    const open = await newRecipient('unlocked')
    const shut = await newRecipient('shut')
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-e2e-switch-'))
    const lost = `enc:v1:00000000:${Buffer.alloc(40).toString('base64')}`
    const file = path.join(dataDir, 'accounts.json')
    fs.writeFileSync(file, JSON.stringify([
      { id: 'acct-open', ...accountBody(open.email), davUrl: undefined },
      { id: 'acct-shut', ...accountBody(shut.email), davUrl: undefined, imapPass: lost, smtpPass: lost }
    ]), { mode: 0o600 })
    const port = await freePort()
    proc = spawn(process.execPath, ['server/index.js'], {
      env: {
        ...process.env, PORT: String(port), HOST: '127.0.0.1', LEOPOSTA_TOKEN: TOKEN, LEOPOSTA_DATA_DIR: dataDir,
        LEOPOSTA_DIST_DIR: desktop ? 'dist-e2e-desktop' : 'dist-e2e', ALLOWED_ORIGINS: `http://127.0.0.1:${port}`, LEOPOSTA_GOA: 'off', LEOPOSTA_KEYRING: 'off'
      },
      stdio: 'ignore'
    })
    const base = `http://127.0.0.1:${port}`
    await expect.poll(async () => (await fetch(`${base}/api/health`).catch(() => null))?.status ?? 0, { timeout: 20_000 }).toBe(200)
    await open.createFolder('OnlyInTheOpenAccount')
    await open.seed('INBOX', [{ subject: 'Belongs to the open account' }])
    await shut.seed('INBOX', [{ subject: 'Belongs to the shut account' }])

    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    let asked = () => {}
    const listAsked = new Promise<void>((resolve) => { asked = resolve })
    const slow = /\/api\/(folders$|messages\?folder=INBOX)/
    await page.route(slow, async (route) => {
      if (route.request().headers()['x-account'] !== open.email) return route.continue()
      if (route.request().url().includes('/api/messages')) asked()
      await held
      await route.continue()
    })
    await page.goto(base + '/')
    await listAsked

    const forShut: string[] = []
    page.on('request', (r) => {
      const url = new URL(r.url())
      const account = r.headers()['x-account'] ?? url.searchParams.get('account')
      if (account === shut.email && /\/api\/(folders|messages|search|idle)/.test(url.pathname)) forShut.push(url.pathname)
    })
    const switcher = page.getByLabel('Account', { exact: true })
    await switcher.selectOption('acct-shut')
    const late = ['/api/messages', '/api/folders'].map((path) => page.waitForResponse((r) => new URL(r.url()).pathname === path))
    release()
    await Promise.all(late.map(async (r) => (await r).finished()))
    await openPreferences(page)
    await page.keyboard.press('Escape')
    await expect(page.locator('.settings-modal')).toHaveCount(0)
    await expect(page.locator('.message-row')).toHaveCount(0)
    await expect(page.getByText('OnlyInTheOpenAccount')).toHaveCount(0)

    const searched = page.waitForRequest(/\/api\/search/, { timeout: 1500 }).then(() => true, () => false)
    await page.getByPlaceholder(/^Search/).first().fill('account')
    expect(await searched).toBe(false)
    expect(forShut).toEqual([])
    await page.getByPlaceholder(/^Search/).first().fill('')

    const saved = await page.request.put(`${base}/api/accounts/${encodeURIComponent(shut.email)}`, {
      headers: { 'x-leoposta-token': TOKEN },
      data: { imapPass: accountBody(shut.email).imapPass, smtpPass: accountBody(shut.email).smtpPass }
    })
    expect(saved.status()).toBe(200)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(page.locator('.message-row').filter({ hasText: 'Belongs to the shut account' })).toBeVisible()
  })
})
