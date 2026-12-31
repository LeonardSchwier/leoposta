import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import resend from '../../docs/contracts/manual-resend.json' with { type: 'json' }
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { APIRequestContext, Page, Route } from '@playwright/test'
import { test, expect, TOKEN, accountBody } from './fixtures'
import { settled, trackRequests } from './settled'
import { openCompose, typeRecipients, fillMessage, sendAndClose, newRecipient, addrs, waitParsed, waitSeeded, envelopesFor, unique } from './helpers-sending'
import { openPreferences, toast } from './helpers-actions'
import { copied, offlineStatus } from './helpers-offline'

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

  for (const action of ['deliver', 'discard']) test('the browser outbox settles a taken-back draft even if IMAP recovered before the browser on ' + action, async ({ app, context, request, baseURL, mailbox, user }) => {
    test.setTimeout(150_000)
    const rcpt = await newRecipient()
    const subject = unique('Before take-back')
    const revised = unique('Revised')
    const sync = () => request.post(baseURL + '/api/offline/sync', { headers: H, data: { email: user } })
    await mailbox.createFolder('Drafts')
    await mailbox.seed('INBOX', [{ subject: 'Anchor', text: 'Anchor' }])
    await sync()
    await copied(request, baseURL!, user, 1)
    await app.reload()
    await openPreferences(app, 'General')
    await app.getByLabel('Undo Send').selectOption({ label: '30 seconds' })
    await app.getByRole('button', { name: 'Close preferences' }).click()
    await write(app, rcpt.email, subject)
    await pressSend(app)
    await expect(toast(app)).toContainText('in 30 s')
    await settled(app)
    stack('stop-imap')
    try {
      await toast(app).getByRole('button', { name: 'Undo' }).click()
      await expect(compose(app)).toBeVisible()
      expect((await offlineStatus(request, baseURL!, user)).changes.pending).toBe(1)
      await compose(app).locator('#compose-subject').fill(revised)
      await context.setOffline(true)
      await pressSend(app)
      await expect(app.locator('.queue-badge')).toContainText('1 queued')
      if (action === 'discard') {
        await app.locator('.queue-badge').click()
        app.once('dialog', d => d.accept())
        await app.getByRole('button', { name: 'Discard "' + revised + '"' }).click()
        await expect(app.locator('.queue-badge')).toHaveCount(0)
      }
    } finally {
      stack('start-imap')
    }
    await sync()
    await mailbox.waitFor('Drafts', m => m.some(d => d.subject === subject) ? true : null)
    await context.setOffline(false)
    await expect(app.locator('.queue-badge')).toHaveCount(0)
    if (action === 'deliver') {
      const [received] = await waitParsed(rcpt, 'INBOX')
      expect(received.subject).toBe(revised)
    }
    await sync()
    await expect.poll(async () => (await mailbox.messages('Drafts')).length).toBe(0)
    expect(await envelopesFor(revised)).toHaveLength(action === 'deliver' ? 1 : 0)
    expect(await envelopesFor(subject)).toHaveLength(0)
  })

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

  test('Compose says the mail may be out, sends nothing by itself, and repeats it with the same Message-ID on request', async ({ app, user, mailbox }) => {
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
    const before = await envelopesFor(subject)
    expect(before).toHaveLength(1)
    const first = await waitParsed(rcpt, 'INBOX', resend.beforeDecision)
    expect(first).toHaveLength(resend.beforeDecision)
    const id = before[0].parsed.messageId
    expect(id).toMatch(/^<[^<>\s]+@[^<>\s]+>$/)
    expect(first[0].messageId).toBe(id)
    expect(await envelopesFor(subject)).toHaveLength(resend.beforeDecision)
    await question.getByRole('button', { name: 'Send again' }).click()
    await expect(compose(app)).toHaveCount(0)
    const received = await waitParsed(rcpt, 'INBOX', resend.afterExplicitResend)
    const copies = await waitParsed(mailbox, 'Sent')
    const sent = await envelopesFor(subject)
    expect(sent).toHaveLength(2)
    expect(sent[0].parsed.messageId).toBe(sent[1].parsed.messageId)
    expect(sent).toHaveLength(resend.afterExplicitResend)
    expect(received).toHaveLength(resend.afterExplicitResend)
    expect(copies).toHaveLength(1)
    for (const envelope of sent) {
      expect(envelope.from).toBe(user)
      expect(envelope.to).toEqual([rcpt.email])
    }
    const messages = [...sent.map(entry => entry.parsed), ...received, ...copies]
    expect(messages.every(message => message.messageId === id)).toBe(resend.sameMessageId)
    for (const message of messages) {
      expect(message.subject).toBe(subject)
      expect(addrs(message.from)).toEqual([user])
      expect(addrs(message.to)).toEqual([rcpt.email])
      expect(message.text?.trim()).toBe('One copy is enough.')
    }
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

test.describe('own backend', () => {
  let proc: ChildProcess | null = null
  let dir = ''
  let base = ''
  test.beforeEach(async () => {
    test.setTimeout(90_000)
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-e2e-killed-'))
    const port = await new Promise<number>((resolve) => {
      const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port: free } = probe.address() as net.AddressInfo; probe.close(() => resolve(free)) })
    })
    base = `http://127.0.0.1:${port}`
  })
  test.afterEach(() => {
    proc?.kill('SIGKILL')
    proc = null
    fs.rmSync(dir, { recursive: true, force: true })
  })
  async function start(desktop: boolean) {
    proc = spawn(process.execPath, ['server/index.js'], {
      env: {
        ...process.env, PORT: new URL(base).port, HOST: '127.0.0.1', LEOPOSTA_TOKEN: TOKEN, LEOPOSTA_DATA_DIR: dir, LEOPOSTA_DIST_DIR: desktop ? 'dist-e2e-desktop' : 'dist-e2e',
        ALLOWED_ORIGINS: base, LEOPOSTA_GOA: 'off', LEOPOSTA_KEYRING: 'off'
      },
      stdio: 'ignore'
    })
    await expect.poll(async () => (await fetch(`${base}/api/health`).catch(() => null))?.status ?? 0, { timeout: 20_000 }).toBe(200)
  }
  async function stop(signal: NodeJS.Signals) {
    const ended = new Promise((resolve) => proc!.once('exit', resolve))
    proc!.kill(signal)
    await ended
  }
  const post = (own: string, url: string, data: unknown) => fetch(`${base}/api${url}`, { method: 'POST', headers: { ...H, 'content-type': 'application/json', 'x-account': own }, body: JSON.stringify(data) })
  async function open(page: Page, desktop: boolean) {
    if (!desktop) await page.context().request.post(`${base}/api/session`, { headers: H })
    await page.goto(base + '/')
  }

  test('after a crash in the middle of a send the mail is not sent again and the user is asked', async ({ page, desktop }) => {
    const own = await newRecipient('killed')
    const rcpt = await newRecipient('unanswered-')
    const subject = unique('Killed')
    await start(desktop)
    expect((await post(own.email, '/accounts', { ...accountBody(own.email), davUrl: undefined })).status).toBe(200)
    expect((await post(own.email, '/send', { to: [rcpt.email], subject, body: 'Once', undoDelay: 1 })).status).toBe(200)
    await waitParsed(rcpt, 'INBOX')
    await stop('SIGKILL')
    await start(desktop)
    await open(page, desktop)
    const notice = page.getByTestId('delivery-review')
    await expect(notice).toContainText(`“${subject}” may already have been sent`)
    await notice.getByRole('button', { name: 'Review' }).click()
    await expect(page.getByTestId('scheduled-item').filter({ hasText: subject })).toHaveAttribute('data-status', 'unknown')
    expect(await envelopesFor(subject)).toHaveLength(1)
    expect(await rcpt.messages('INBOX')).toHaveLength(1)
  })

  test('after an update, a mail the older version may have sent waits for the user, and one it surely did not send goes out', async ({ page, desktop }) => {
    const own = await newRecipient('updated')
    const rcpt = await newRecipient()
    const [unclear, harmless] = [unique('Unclear before'), unique('Harmless before')]
    await start(desktop)
    expect((await post(own.email, '/accounts', { ...accountBody(own.email), davUrl: undefined })).status).toBe(200)
    await stop('SIGTERM')
    const now = Date.now()
    const old = (id: string, subject: string, lastError: string) => ({
      id, from: { name: 'Erika', address: own.email }, to: rcpt.email, subject, text: 'Once', accountId: own.email, status: 'pending', scheduled: new Date(now - 60_000).toISOString(),
      messageId: `<${id}-${now}@example.test>`, attempts: 1, firstAttemptAt: new Date(now - 50_000).toISOString(), nextAttemptAt: new Date(now + 15_000).toISOString(), lastError
    })
    fs.writeFileSync(path.join(dir, 'scheduled.json'), JSON.stringify([
      old('unclear', unclear, 'ETIMEDOUT: Timeout'), old('harmless', harmless, 'ESOCKET: connect ECONNREFUSED 127.0.0.1:587')
    ]), { mode: 0o600 })
    await start(desktop)
    await open(page, desktop)
    await expect(page.getByTestId('delivery-review')).toContainText(`“${unclear}” may already have been sent`)
    expect((await rcpt.waitFor('INBOX', (m) => (m.length ? m : null), 60_000)).map((m) => m.subject)).toEqual([harmless])
    expect(await envelopesFor(unclear)).toHaveLength(0)
  })
})

test.describe('mail held on the server', () => {
  test.use({ allowApiErrors: [[/POST \/api\/send -> (409 .*(send_unknown|withdrawn)|500)/, /POST .*\/api\/send failed/, /ERR_FAILED/, /ERR_INTERNET_DISCONNECTED/, /Failed to fetch/, /Failed to load/, /status of (409|500)/], { scope: 'test' }] })
  const list = async (request: APIRequestContext, baseURL: string, subject: string) =>
    ((await (await request.get(`${baseURL}/api/scheduled`, { headers: H })).json()).messages as { id: string, subject: string, status: string }[]).filter((m) => m.subject.startsWith(subject))

  test('a refused changed version leaves the held one waiting for the user, and a cancelled one is sent only after a question', async ({ app, request, baseURL }) => {
    const rcpt = await newRecipient()
    const subject = unique('Held once')
    await openPreferences(app, 'General')
    await app.getByLabel('Undo Send').selectOption({ label: '30 seconds' })
    await app.getByRole('button', { name: 'Close preferences' }).click()
    await write(app, rcpt.email, subject)
    await app.route('**/api/send', async (route) => { await route.fetch(); await route.abort() }, { times: 1 })
    await pressSend(app)
    await expect(compose(app)).toContainText('Could not send')
    expect(await list(request, baseURL!, subject)).toMatchObject([{ status: 'pending' }])

    await app.route('**/api/send', (route) => {
      const { undoDelay, ...now } = route.request().postDataJSON()
      return undoDelay ? route.continue({ postData: JSON.stringify({ ...now, to: [`refused-${rcpt.email}`], subject: `${subject} changed` }) }) : route.continue()
    }, { times: 1 })
    await pressSend(app)
    await expect(compose(app)).toContainText('Recipient address rejected')
    const [held] = await list(request, baseURL!, subject)
    expect(held).toMatchObject({ subject, status: 'failed' })
    await expect(app.getByTestId('delivery-review')).toContainText(subject)

    expect((await request.delete(`${baseURL}/api/scheduled/${held.id}`, { headers: H })).status()).toBe(200)
    await pressSend(app)
    const question = app.getByRole('dialog', { name: 'Send the cancelled message?' })
    await expect(question).toContainText('was cancelled')
    expect(await list(request, baseURL!, subject)).toEqual([])
    expect(await envelopesFor(subject)).toHaveLength(0)
    await question.getByRole('button', { name: 'Send anyway' }).click()
    await expect(compose(app)).toHaveCount(0)
    await app.getByRole('button', { name: 'Send Now' }).click()
    expect((await waitParsed(rcpt, 'INBOX'))[0].subject).toBe(subject)
    expect(await envelopesFor(subject)).toHaveLength(1)
  })

  test('a held mail cancelled on the server is not sent by the browser when it reconnects', async ({ app, context, request, baseURL }) => {
    const rcpt = await newRecipient()
    const subject = unique('Cancelled meanwhile')
    await openPreferences(app, 'General')
    await app.getByLabel('Undo Send').selectOption({ label: '30 seconds' })
    await app.getByRole('button', { name: 'Close preferences' }).click()
    await write(app, rcpt.email, subject)
    await app.route('**/api/send', async (route) => {
      await route.fetch()
      await context.setOffline(true)
      await route.abort('internetdisconnected')
    }, { times: 1 })
    await pressSend(app)
    await expect(app.locator('.queue-badge')).toContainText('1 queued')
    const [held] = await list(request, baseURL!, subject)
    expect((await request.delete(`${baseURL}/api/scheduled/${held.id}`, { headers: H })).status()).toBe(200)
    await context.setOffline(false)
    await expect(app.locator('.queue-badge')).toContainText('1 unsent')
    await app.locator('.queue-badge').click()
    await expect(app.getByTestId('outbox-unsure')).toContainText('was cancelled')
    expect(await envelopesFor(subject)).toHaveLength(0)
    app.once('dialog', (d) => d.accept())
    await app.getByRole('button', { name: `Send "${subject}" anyway` }).click()
    expect((await waitParsed(rcpt, 'INBOX'))[0].subject).toBe(subject)
    expect(await envelopesFor(subject)).toHaveLength(1)
  })

  test('Edit on a mail that became unknown while the list was open does not treat it as waiting, and Send asks', async ({ app, request, baseURL }) => {
    const rcpt = await newRecipient('dropped-once-')
    const subject = unique('Stale list')
    const held = await request.post(`${baseURL}/api/send`, { headers: H, data: { to: [rcpt.email], subject, body: 'One copy is enough.', undoDelay: 60 } })
    const { scheduledId } = await held.json()
    await app.locator('.sidebar .folder-item', { hasText: 'Scheduled' }).click()
    const item = app.getByTestId('scheduled-item').filter({ hasText: subject })
    await expect(item).toHaveAttribute('data-status', 'pending')
    expect((await request.post(`${baseURL}/api/scheduled/${scheduledId}/send-now`, { headers: H })).status()).toBe(502)
    await item.getByRole('button', { name: `Edit "${subject}"` }).click()
    await waitSeeded(app)
    await pressSend(app)
    const question = app.getByRole('dialog', { name: 'Send this message again?' })
    await expect(question).toContainText('may already have been sent')
    expect(await list(request, baseURL!, subject)).toMatchObject([{ status: 'unknown' }])
    expect(await envelopesFor(subject)).toHaveLength(1)
    await question.getByRole('button', { name: 'Send again' }).click()
    await expect(compose(app)).toHaveCount(0)
    expect(await envelopesFor(subject)).toHaveLength(2)
    expect(await list(request, baseURL!, subject)).toEqual([])
  })
})

test.describe('left by an older version', () => {
  test.use({ allowApiErrors: [[/POST \/api\/send -> 409 .*send_unknown/, /status of 409/], { scope: 'test' }] })

  test('a queued mail of an older version is not sent without asking', async ({ app }) => {
    const rcpt = await newRecipient()
    const subject = unique('Queued before the update')
    await app.evaluate(() => new Promise<void>((resolve, reject) => {
      const reset = indexedDB.deleteDatabase('leoposta-queue')
      reset.onsuccess = () => resolve()
      reset.onerror = () => reject(reset.error)
    }))
    await app.evaluate(([to, title]) => new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('leoposta-queue', 2)
      req.onupgradeneeded = () => { req.result.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true }) }
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const tx = req.result.transaction('outbox', 'readwrite')
        tx.objectStore('outbox').add({ to: [to], subject: title, body: 'Old', createdAt: new Date().toISOString() })
        tx.oncomplete = () => { req.result.close(); resolve() }
      }
    }), [rcpt.email, subject])
    await app.reload()
    await expect(app.locator('.queue-badge')).toContainText('1 unsent')
    await app.locator('.queue-badge').click()
    await expect(app.getByTestId('outbox-unsure')).toContainText('may already have been sent')
    expect(await envelopesFor(subject)).toHaveLength(0)
    app.once('dialog', (d) => d.accept())
    await app.getByRole('button', { name: `Send "${subject}" again` }).click()
    expect((await waitParsed(rcpt, 'INBOX'))[0].subject).toBe(subject)
    expect(await envelopesFor(subject)).toHaveLength(1)
  })
})
