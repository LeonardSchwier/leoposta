import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test, expect, TOKEN, accountBody } from './fixtures'
import { openPreferences } from './helpers-actions'
import { newRecipient } from './helpers-sending'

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
  test.afterEach(() => {
    proc?.kill()
    proc = null
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true })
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
    await page.reload()
    await expect(page.locator('.message-row').filter({ hasText: 'Waiting behind the password' })).toBeVisible()
    await expect(note).toHaveCount(0)
    const saved = fs.readFileSync(file, 'utf8')
    expect(saved).not.toContain(`"imapPass": "${lost}"`)
    expect(saved).toMatch(/"imapPass": "enc:v1:(?!00000000)/)
    expect(saved).not.toContain(`"imapPass": "${accountBody(mailbox.email).imapPass}"`)
  })
})
