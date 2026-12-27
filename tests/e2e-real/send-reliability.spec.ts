import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { Page, Route } from '@playwright/test'
import { test, expect, TOKEN, accountBody } from './fixtures'
import { settled, trackRequests } from './settled'
import { openCompose, typeRecipients, fillMessage, sendAndClose, newRecipient, waitParsed, envelopesFor, unique } from './helpers-sending'
import { openPreferences, toast } from './helpers-actions'
import { copied } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }
const stack = (cmd: string) => execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' })
const compose = (app: Page) => app.locator('.modal.compose')
const pressSend = (app: Page) => compose(app).getByRole('button', { name: 'Send', exact: true }).click()

async function write(app: Page, to: string, subject: string) {
  await openCompose(app)
  await typeRecipients(app, 'to', to)
  await fillMessage(app, subject, 'One copy is enough.')
}

test.describe('browser outbox', () => {
  test.use({ allowApiErrors: [[/ERR_INTERNET_DISCONNECTED/, /Failed to fetch/, /Failed to load/], { scope: 'test' }] })

  test('a queued mail open in one window is not sent by another one that starts, and is recovered when the first is gone', async ({ app, context, desktop }) => {
    const rcpt = await newRecipient()
    const subject = unique('Open elsewhere')
    await write(app, rcpt.email, subject)
    await context.setOffline(true)
    await pressSend(app)
    await expect(app.locator('.queue-badge')).toContainText('1 queued')
    await app.locator('.queue-badge').click()
    await app.getByRole('dialog', { name: 'Unsent messages' }).getByRole('button', { name: `Edit "${subject}"` }).click()
    await expect(compose(app)).toBeVisible()
    await context.setOffline(false)

    const other = await context.newPage()
    trackRequests(other)
    if (desktop) await other.addInitScript((t) => { (window as unknown as Record<string, string>).__LEOPOSTA_DESKTOP_TOKEN__ = t }, TOKEN)
    await other.goto(app.url())
    await expect(other.locator('.queue-badge')).toContainText('1 unsent')
    await settled(other)
    await other.locator('.queue-badge').click()
    const outbox = other.getByRole('dialog', { name: 'Unsent messages' })
    await outbox.getByRole('button', { name: 'Retry now' }).click()
    await expect(outbox.getByRole('button', { name: 'Retry now' })).toBeEnabled()
    await outbox.getByRole('button', { name: `Edit "${subject}"` }).click()
    await expect(outbox.getByRole('alert')).toContainText('open in another window')
    expect(await envelopesFor(subject)).toHaveLength(0)

    await app.close()
    await other.reload()
    expect((await waitParsed(rcpt, 'INBOX'))[0].subject).toBe(subject)
    await expect(other.locator('.queue-badge')).toHaveCount(0)
    expect(await envelopesFor(subject)).toHaveLength(1)
  })

  test('a mail the server sent while the browser lost its connection is not sent again on reconnect', async ({ app, context, mailbox }) => {
    const rcpt = await newRecipient()
    const subject = unique('Answer lost')
    await write(app, rcpt.email, subject)
    const cutOff = async (route: Route) => {
      await route.fetch()
      await context.setOffline(true)
      await route.abort('internetdisconnected')
    }
    await app.route('**/api/send', cutOff)
    await pressSend(app)
    await expect(app.locator('.queue-badge')).toContainText('1 queued')
    expect(await envelopesFor(subject)).toHaveLength(1)
    await app.unroute('**/api/send', cutOff)
    await context.setOffline(false)
    await expect(app.locator('.queue-badge')).toHaveCount(0)
    await settled(app)
    expect(await envelopesFor(subject)).toHaveLength(1)
    expect(await waitParsed(rcpt, 'INBOX')).toHaveLength(1)
    await mailbox.waitFor('Sent', (m) => m.filter((x) => x.subject === subject).length === 1)
  })
})

test.describe('the mail server does not confirm', () => {
  test.use({ allowApiErrors: [[/POST \/api\/send -> 409 .*send_unknown/, /status of 409/], { scope: 'test' }] })

  test('Compose says the mail may be out, sends nothing by itself, and repeats it with the same Message-ID on request', async ({ app }) => {
    const rcpt = await newRecipient('dropped-once-')
    const subject = unique('No confirmation')
    await write(app, rcpt.email, subject)
    await pressSend(app)
    const question = app.getByRole('dialog', { name: 'Send this message again?' })
    await expect(question).toContainText('may already have been sent')
    await question.getByRole('button', { name: 'Keep editing' }).click()
    await expect(compose(app).locator('#compose-subject')).toHaveValue(subject)
    await pressSend(app)
    await expect(question).toBeVisible()
    expect(await envelopesFor(subject)).toHaveLength(1)
    await question.getByRole('button', { name: 'Send again' }).click()
    await expect(compose(app)).toHaveCount(0)
    const sent = await envelopesFor(subject)
    expect(sent).toHaveLength(2)
    expect(sent[0].parsed.messageId).toBe(sent[1].parsed.messageId)
  })
})

test('a held mail with an unknown outcome waits for a decision in Scheduled mail', async ({ app }) => {
  const rcpt = await newRecipient('dropped-once-')
  const subject = unique('Held and unknown')
  await openPreferences(app, 'General')
  await app.getByLabel('Undo Send').selectOption({ label: '5 seconds' })
  await app.getByRole('button', { name: 'Close preferences' }).click()
  await write(app, rcpt.email, subject)
  await sendAndClose(app)
  await expect(toast(app)).toContainText('in 5 s')
  const notice = app.getByTestId('delivery-review')
  await expect(notice).toContainText(`“${subject}” may already have been sent`, { timeout: 20_000 })
  await notice.getByRole('button', { name: 'Review' }).click()
  const item = app.getByRole('dialog', { name: 'Scheduled mail' }).getByTestId('scheduled-item').filter({ hasText: subject })
  await expect(item).toHaveAttribute('data-status', 'unknown')
  expect(await envelopesFor(subject)).toHaveLength(1)
  app.once('dialog', (d) => d.accept())
  await item.getByRole('button', { name: `Discard "${subject}"` }).click()
  await expect(item).toHaveCount(0)
  await expect(notice).toHaveCount(0)
  expect(await envelopesFor(subject)).toHaveLength(1)
})

test('a delivered mail without a copy in Sent gives a lasting notice that offers no second send', async ({ app, request, baseURL, user, mailbox }) => {
  const subject = unique('No Sent copy')
  await mailbox.seed('INBOX', [{ subject: 'Anchor', text: 'Anchor' }])
  await request.post(`${baseURL}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, baseURL!, user, 1)
  await app.reload()
  await write(app, 'log-only-anna@example.test', subject)
  stack('stop-imap')
  const notice = app.getByTestId('delivery-no-copy')
  try {
    await sendAndClose(app)
    await expect(notice).toContainText(`“${subject}” to log-only-anna@example.test was sent, but no copy could be saved`)
  } finally {
    stack('start-imap')
  }
  await app.reload()
  await expect(notice).toBeVisible()
  await expect(notice.getByRole('button')).toHaveText(['Dismiss'])
  expect(await envelopesFor(subject)).toHaveLength(1)
  expect((await mailbox.messages('Sent').catch(() => [])).filter((m) => m.subject === subject)).toHaveLength(0)
  await notice.getByRole('button', { name: 'Dismiss' }).click()
  await expect(notice).toHaveCount(0)
  await settled(app)
  await app.reload()
  await expect(app.locator('.sidebar')).toBeVisible()
  await settled(app)
  await expect(notice).toHaveCount(0)
  await expect(app.locator('.queue-badge')).toHaveCount(0)
})

test.describe('drafts', () => {
  test.use({ allowApiErrors: [[/POST .*\/api\/drafts failed/, /ERR_FAILED/], { scope: 'test' }] })

  test('saving a draft again after the answer was lost leaves one draft with the latest text', async ({ app, mailbox }) => {
    const subject = unique('Draft twice')
    await write(app, 'anna@example.test', subject)
    let first = true
    await app.route('**/api/drafts', async (route) => {
      if (!first) return route.continue()
      first = false
      await route.fetch()
      await route.abort()
    })
    const save = compose(app).getByRole('button', { name: 'Save Draft' })
    const failure = app.waitForEvent('dialog').then(async (d) => { const text = d.message(); await d.accept(); return text })
    await save.click()
    expect(await failure).toContain('Failed to save draft')
    await mailbox.waitFor('Drafts', (m) => m.filter((x) => x.subject === subject).length === 1)
    await compose(app).locator('#compose-body').fill('The latest text.')
    await save.click()
    await expect(compose(app)).toHaveCount(0)
    const drafts = (await mailbox.messages('Drafts')).filter((m) => m.subject === subject)
    expect(drafts).toHaveLength(1)
    expect(drafts[0].source).toContain('The latest text.')
  })
})

test.describe('the backend is killed while it sends', () => {
  let proc: ChildProcess | null = null
  let dir = ''
  test.afterEach(() => {
    proc?.kill('SIGKILL')
    proc = null
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  test('after the restart the mail is not sent again and the user is asked', async ({ page, desktop }) => {
    test.setTimeout(90_000)
    const own = await newRecipient('killed')
    const rcpt = await newRecipient('unanswered-')
    const subject = unique('Killed')
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-e2e-killed-'))
    const port = await new Promise<number>((resolve) => {
      const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port: free } = probe.address() as net.AddressInfo; probe.close(() => resolve(free)) })
    })
    const base = `http://127.0.0.1:${port}`
    const start = async () => {
      proc = spawn(process.execPath, ['server/index.js'], {
        env: {
          ...process.env, PORT: String(port), HOST: '127.0.0.1', LEOPOSTA_TOKEN: TOKEN, LEOPOSTA_DATA_DIR: dir, LEOPOSTA_DIST_DIR: desktop ? 'dist-e2e-desktop' : 'dist-e2e',
          ALLOWED_ORIGINS: base, LEOPOSTA_GOA: 'off', LEOPOSTA_KEYRING: 'off'
        },
        stdio: 'ignore'
      })
      await expect.poll(async () => (await fetch(`${base}/api/health`).catch(() => null))?.status ?? 0, { timeout: 20_000 }).toBe(200)
    }
    const post = (url: string, data: unknown) => fetch(`${base}/api${url}`, { method: 'POST', headers: { ...H, 'content-type': 'application/json', 'x-account': own.email }, body: JSON.stringify(data) })
    await start()
    expect((await post('/accounts', { ...accountBody(own.email), davUrl: undefined })).status).toBe(200)
    expect((await post('/send', { to: [rcpt.email], subject, body: 'Once', undoDelay: 1 })).status).toBe(200)
    await waitParsed(rcpt, 'INBOX')
    const ended = new Promise((resolve) => proc!.once('exit', resolve))
    proc!.kill('SIGKILL')
    await ended
    await start()
    if (!desktop) await page.context().request.post(`${base}/api/session`, { headers: H })
    await page.goto(base + '/')
    const notice = page.getByTestId('delivery-review')
    await expect(notice).toContainText(`“${subject}” may already have been sent`)
    await notice.getByRole('button', { name: 'Review' }).click()
    await expect(page.getByTestId('scheduled-item').filter({ hasText: subject })).toHaveAttribute('data-status', 'unknown')
    expect(await envelopesFor(subject)).toHaveLength(1)
    expect(await rcpt.messages('INBOX')).toHaveLength(1)
  })
})
