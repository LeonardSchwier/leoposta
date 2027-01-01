import { settled } from './settled'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test, expect, TOKEN } from './fixtures'
import { moreMenu, openRow } from './helpers-actions'
import { expectList, specialItem } from './helpers-folders'
import { copied, withPreviousCopy } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }
const NOTE = 'Offline — showing the copy on this computer'
const imap = (cmd: 'stop-imap' | 'start-imap') => execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' })

test.use({ allowApiErrors: [/api\/idle/] })

test('offline mail stays readable when a live conversation and a snooze cannot reach IMAP', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(120_000)
  const id = '<root-note@example.test>'
  const subject = 'Current note'
  await mailbox.seed('INBOX', [
    { subject: 'Earlier note', messageId: id, text: 'The first message.', flags: ['\\Seen'] },
    { subject, messageId: '<current-note@example.test>', references: id, inReplyTo: id, text: 'Read this saved reply.', flags: ['\\Seen'] },
  ])
  const before = await mailbox.messages('INBOX')
  expect(before).toHaveLength(2)
  const uid = before.find(m => m.subject === subject)!.uid
  const headers = { ...H, 'x-account': user }
  const api = baseURL + '/api'
  const path = api + '/message/' + uid
  const waiting = async () => {
    const response = await request.get(api + '/snoozed', { headers })
    expect(response.status()).toBe(200)
    expect(await response.json()).toEqual({ snoozed: [] })
  }
  await waiting()
  const sync = await request.post(api + '/offline/sync', { headers, data: { email: user } })
  expect(sync.ok()).toBe(true)
  await copied(request, baseURL!, user, 2)
  try {
    imap('stop-imap')
    await app.reload()
    await expect(app.getByText(NOTE)).toBeVisible()
    await openRow(app, subject)
    await expect(app.locator('.message-content')).toContainText('Read this saved reply.')
    const unavailable = await request.get(path + '/thread?folder=INBOX', { headers })
    expect(unavailable.status()).toBe(503)
    expect(await unavailable.json()).toEqual({ error: 'The conversation needs the mail server, which cannot be reached.' })
    const until = new Date(Date.now() + 3_600_000).toISOString()
    const refused = await request.post(path + '/snooze', { headers, data: { folder: 'INBOX', until } })
    expect(refused.status()).toBe(502)
    expect(await refused.json()).toEqual({ error: 'The mail server cannot be reached.' })
    await waiting()
    await expect(app.locator('.message-content')).toContainText('Read this saved reply.')
  } finally {
    imap('start-imap')
  }
  const thread = await request.get(path + '/thread?folder=INBOX', { headers })
  expect(thread.status()).toBe(200)
  const result = await thread.json()
  expect(result.failed).toEqual([])
  expect(result.messages).toHaveLength(2)
  expect(result.messages).toEqual(expect.arrayContaining([
    expect.objectContaining({ subject, current: true }),
    expect.objectContaining({ subject: 'Earlier note', current: false }),
  ]))
  await waiting()
  const records = (messages: typeof before) => messages.map(({ uid, subject, source, flags }) =>
    ({ uid, subject, source, read: flags.includes('\\Seen') }))
  expect(records(await mailbox.messages('INBOX'))).toEqual(records(before))
})

test('the shared offline MIME message keeps its raw headers, body and binary attachment when IMAP is down', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(120_000)
  const raw = readFileSync('android/app/src/androidTest/assets/offline-mail.eml', 'utf8').replace(/\r?\n/g, '\r\n')
  await mailbox.with(c => c.append('INBOX', Buffer.from(raw)))
  const messages = await mailbox.messages('INBOX')
  expect(messages).toHaveLength(1)
  const original = messages[0].source?.split('\r\n\r\n')[0]
  expect(original).toContain('X-Fixture: header only')
  await request.post(`${baseURL}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, baseURL!, user, 1)
  imap('stop-imap')
  try {
    await app.reload()
    await expect(app.getByText(NOTE)).toBeVisible()
    await openRow(app, 'Offline attachment')
    await expect(app.locator('.message-content')).toContainText('Text from the saved copy.')
    await expect(app.locator('.attachments')).toContainText('offline.bin')
    await moreMenu(app, /^Show Headers/)
    const dialog = app.getByRole('dialog', { name: 'Message Headers' })
    const shown = dialog.getByTestId('raw-headers')
    await expect(shown).toContainText('X-Fixture: header only')
    await expect.poll(async () => (await shown.textContent())?.trim()).toBe(original?.trim())
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    const path = `${baseURL}/api/message/${messages[0].uid}`
    const detail = await (await request.get(path + '?folder=INBOX', { headers: H })).json()
    expect(detail.offline).toBe(true)
    expect(detail.attachments).toHaveLength(1)
    const file = await request.get(path + '/attachment/' + detail.attachments[0].id + '?folder=INBOX', { headers: H })
    expect(file.status()).toBe(200)
    expect(await file.body()).toEqual(Buffer.from([0, 1, 2, 255, 128]))
  } finally {
    imap('start-imap')
  }
})

test('with the mail server stopped, folders, lists, mail, attachments and search all work from the copy; when it is back the note is gone', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(120_000)
  const base = baseURL!
  const day = (n: number) => new Date(Date.UTC(2024, 0, n, 10))
  await mailbox.createFolder('Archive/Old')
  await mailbox.seed('INBOX', [
    { subject: 'Quarterly numbers', from: 'Erika Muster <erika@example.test>', text: 'The numbers are attached. Pineapple.', date: day(3), attachments: [{ filename: 'report.txt', content: 'quarterly figures' }] },
    { subject: 'Lunch on Friday', from: 'Max Beispiel <max@example.test>', text: 'Are you free for lunch?', date: day(2) },
    { subject: 'Hello', from: 'Anna Probe <anna@example.test>', text: 'Plain hello.', date: day(1) },
  ])
  await mailbox.seed('Archive/Old', [{ subject: 'Old thing', text: 'Archived quokka.', date: day(1) }])
  await app.reload()
  await expectList(app, ['Quarterly numbers', 'Lunch on Friday', 'Hello'])
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 4)
  const quarterly = (await mailbox.messages('INBOX')).find((m) => m.subject === 'Quarterly numbers')!

  imap('stop-imap')
  try {
    await app.reload()
    await expect(app.locator('.sidebar')).toBeVisible()
    await expectList(app, ['Quarterly numbers', 'Lunch on Friday', 'Hello'])
    await expect(app.getByText(NOTE)).toBeVisible()

    await app.locator('.sidebar .folder-name', { hasText: /^Old$/ }).click()
    await expectList(app, ['Old thing'])
    await specialItem(app, 'Inbox').click()
    await expectList(app, ['Quarterly numbers', 'Lunch on Friday', 'Hello'])

    await app.locator('.message-row', { hasText: 'Quarterly numbers' }).click()
    await expect(app.locator('.attachments')).toContainText('report.txt')
    await expect(app.locator('.message-content')).toContainText('The numbers are attached. Pineapple.')
    const detail = await (await request.get(`${base}/api/message/${quarterly.uid}?folder=INBOX`, { headers: H })).json()
    expect(detail.offline).toBe(true)
    const file = await request.get(`${base}/api/message/${quarterly.uid}/attachment/${detail.attachments[0].id}?folder=INBOX`, { headers: H })
    expect(file.status()).toBe(200)
    expect(await file.text()).toBe('quarterly figures')

    await app.locator('[data-search-input]').fill('pineapple')
    await expectList(app, ['Quarterly numbers'])
    await app.locator('[data-search-input]').fill('lunch')
    await expectList(app, ['Lunch on Friday'])
  } finally {
    imap('start-imap')
  }

  await app.locator('[data-search-input]').fill('')
  await app.reload()
  await expectList(app, ['Quarterly numbers', 'Lunch on Friday', 'Hello'])
  await expect(app.getByText(NOTE)).toHaveCount(0)
  const live = await (await request.get(`${base}/api/message/${quarterly.uid}?folder=INBOX`, { headers: H })).json()
  expect(live.offline).toBeUndefined()
})

test('oldest first keeps later offline pages across refresh when the last arrival is backdated', async ({ app, request, baseURL, user, mailbox }) => {
  await mailbox.seed('INBOX', Array.from({ length: 52 }, (_, i) => ({
    subject: `Arrival ${i + 1}`, text: 'Hello', date: new Date(Date.UTC(2025, 0, i === 51 ? 1 : i + 2))
  })))
  await request.post(`${baseURL}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, baseURL!, user, 52)
  await app.evaluate(() => localStorage.setItem('leoposta:refreshInterval', '5m'))
  await app.clock.install()
  imap('stop-imap')
  try {
    await app.reload()
    await expect(app.getByText(NOTE)).toBeVisible()
    await app.getByRole('button', { name: 'Sort by date' }).click()
    const rows = app.locator('.message-row .message-subject')
    await expect(rows.first()).toHaveText('Arrival 52')
    const more = app.getByRole('button', { name: 'Load more' })
    await more.click()
    await expect(more).toHaveCount(0)
    await expect(rows.last()).toHaveText('Arrival 51')
    const refresh = app.waitForResponse((res) => res.url().includes('/api/messages?') && res.url().includes('order=asc'))
    await app.clock.fastForward('05:01')
    expect((await (await refresh).json()).offline).toBe(true)
    await settled(app)
    await expect(more).toHaveCount(0)
    await expect(rows.last()).toHaveText('Arrival 51')
  } finally {
    imap('start-imap')
  }
  expect(await mailbox.messages('INBOX')).toHaveLength(52)
})

test('a truncated background refresh keeps the offline notice and both older messages accessible', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(120_000)
  const subjects = Array.from({ length: 52 }, (_, i) => 'Saved row ' + (i + 1))
  await mailbox.seed('INBOX', subjects.map((subject, i) => ({
    subject, text: subject, date: new Date(Date.UTC(2025, 0, i + 1))
  })))
  const original = await mailbox.messages('INBOX')
  expect(original).toHaveLength(52)
  expect((await request.post(baseURL + '/api/offline/sync', { headers: H, data: { email: user } })).status()).toBe(202)
  await copied(request, baseURL!, user, 52)
  await app.evaluate(() => localStorage.setItem('leoposta:refreshInterval', '5m'))
  await app.clock.install()
  imap('stop-imap')
  try {
    await app.reload()
    const rows = app.locator('.message-row .message-subject')
    const more = app.getByRole('button', { name: 'Load more' })
    await expect(app.getByText(NOTE)).toBeVisible()
    await expect(rows.first()).toHaveText('Saved row 52')
    await expect(more).toBeVisible()
    await settled(app)
    await app.route('**/api/messages?folder=INBOX&limit=50', async route => {
      const response = await route.fetch()
      expect(response.status()).toBe(200)
      expect(await response.json()).toMatchObject({ offline: true, total: 52 })
      await route.fulfill({ status: 200, contentType: 'application/json', body: (await response.text()).trimEnd().slice(0, -1) })
    }, { times: 1 })
    await app.clock.fastForward('05:01')
    await expect(app.locator('.error-text')).toBeVisible()
    await expect(rows.first()).toHaveText('Saved row 52')
    await expect(app.getByText(NOTE)).toBeVisible()
    await expect(more).toBeEnabled()
    const next = app.waitForResponse(response => response.url().includes('/api/messages?') && response.url().includes('offset=50'))
    await more.click()
    expect(await (await next).json()).toMatchObject({ offline: true, total: 52 })
    await expect(more).toHaveCount(0)
    await app.getByRole('listbox', { name: 'Messages' }).evaluate(el => el.scrollTo(0, el.scrollHeight))
    await expect(rows.nth(-2)).toHaveText('Saved row 2')
    await expect(rows.last()).toHaveText('Saved row 1')
    await expect(app.getByText(NOTE)).toBeVisible()
  } finally {
    imap('start-imap')
  }
  const identities = (messages: typeof original) => messages.map(({ uid, subject, flags }) => [uid, subject, flags.includes('\\Seen')])
  expect(identities(await mailbox.messages('INBOX'))).toEqual(identities(original))
})

test('mail loaded from the copy after a live first page is marked offline and the search reconnects once', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(120_000)
  const subjects = Array.from({ length: 51 }, (_, i) => 'Local mail ' + (i + 1))
  await mailbox.seed('INBOX', subjects.map((subject, i) => ({
    subject, text: subject, date: new Date(Date.UTC(2025, 0, i + 1))
  })))
  const original = await mailbox.messages('INBOX')
  expect(original).toHaveLength(51)
  expect((await request.post(baseURL + '/api/offline/sync', { headers: H, data: { email: user } })).status()).toBe(202)
  await copied(request, baseURL!, user, 51)
  await app.reload()
  const more = app.getByRole('button', { name: 'Load more' })
  const note = app.getByText(NOTE)
  await expect(more).toBeVisible()
  await expect(note).toHaveCount(0)
  await settled(app)
  imap('stop-imap')
  try {
    const next = app.waitForResponse(response => response.url().includes('/api/messages?') && response.url().includes('offset=50'))
    await more.click()
    expect(await (await next).json()).toMatchObject({ offline: true, total: 51 })
    await expect(more).toHaveCount(0)
    await expect(note).toBeVisible()
    await app.getByRole('listbox', { name: 'Messages' }).evaluate(el => el.scrollTo(0, el.scrollHeight))
    await expect(app.locator('.message-row .message-subject').last()).toHaveText('Local mail 1')
    const copiedSearch = app.waitForResponse(response => response.url().includes('/api/search?'))
    await app.locator('[data-search-input]').fill('Local mail 29')
    expect(await (await copiedSearch).json()).toMatchObject({ offline: true, total: 1 })
    await expectList(app, ['Local mail 29'])
    await expect(note).toBeVisible()
  } finally {
    imap('start-imap')
  }
  const syncs: string[] = []
  app.on('request', req => {
    if (new URL(req.url()).pathname === '/api/offline/sync' && req.method() === 'POST') syncs.push(req.headers()['x-account'])
  })
  const liveSearch = app.waitForResponse(response => response.url().includes('/api/search?'))
  const sync = app.waitForResponse(response => new URL(response.url()).pathname === '/api/offline/sync')
  await app.evaluate(() => window.dispatchEvent(new Event('online')))
  expect((await (await liveSearch).json()).offline).toBeUndefined()
  expect((await sync).status()).toBe(202)
  await expectList(app, ['Local mail 29'])
  await expect(note).toHaveCount(0)
  await app.evaluate(() => window.dispatchEvent(new Event('online')))
  await settled(app)
  expect(syncs).toEqual([user])
  const identities = (messages: typeof original) => messages.map(({ uid, subject, flags }) => [uid, subject, flags.includes('\\Seen')])
  expect(identities(await mailbox.messages('INBOX'))).toEqual(identities(original))
})

for (const [cached, total] of [[true, 101], [false, 52], [false, 101]] as const) {
  test(`a live refresh discards a deleted row on a previous ${cached ? 'offline' : 'live'} page in a mailbox of ${total}`, async ({ app, request, baseURL, user, mailbox }) => {
    test.setTimeout(120_000)
    await mailbox.seed('INBOX', Array.from({ length: total }, (_, i) => ({
      subject: 'Mailbox row ' + (i + 1), text: 'Stored', date: new Date(Date.UTC(2025, 0, i + 1)),
      flags: i === 3 ? ['\\Seen'] : []
    })))
    const original = await mailbox.messages('INBOX')
    expect(original).toHaveLength(total)
    const removed = original.find(m => m.subject === 'Mailbox row 2')!
    if (cached) {
      expect((await request.post(baseURL + '/api/offline/sync', { headers: H, data: { email: user } })).status()).toBe(202)
      await copied(request, baseURL!, user, total)
    }
    await app.evaluate(() => localStorage.setItem('leoposta:refreshInterval', '5m'))
    await app.clock.install()
    await app.reload()
    const rows = app.locator('.message-row .message-subject')
    const more = app.getByRole('button', { name: 'Load more' })
    const list = app.getByRole('listbox', { name: 'Messages' })
    const bottom = async () => {
      await settled(app)
      await list.evaluate(el => el.scrollTo(0, el.scrollHeight))
    }
    await expect(rows.first()).toHaveText('Mailbox row ' + total)
    await settled(app)
    if (cached) imap('stop-imap')
    try {
      const next = app.waitForResponse(r => r.url().includes('/api/messages?') && r.url().includes('offset=50'))
      await more.click()
      expect((await (await next).json()).offline === true).toBe(cached)
      await bottom()
      await expect(app.getByText('Mailbox row 2', { exact: true })).toBeVisible()
      if (total === 101 && !cached) {
        await rows.filter({ hasText: /^\s*Mailbox row 4$/ }).click()
        await expect(app.locator('.message-view .message-subject')).toHaveText('Mailbox row 4')
        await settled(app)
      }
      if (cached) await expect(app.getByText(NOTE)).toBeVisible()
    } finally {
      if (cached) imap('start-imap')
    }
    await mailbox.with(async c => {
      const lock = await c.getMailboxLock('INBOX')
      try { expect(await c.messageDelete(String(removed.uid), { uid: true })).toBe(true) } finally { lock.release() }
    })
    await mailbox.seed('INBOX', [{ subject: 'Newest delivery', text: 'New', date: new Date(Date.UTC(2025, 6, 1)) }])
    const refreshed = app.waitForResponse(r => r.url().includes('/api/messages?') && !r.url().includes('offset='))
    await app.clock.fastForward('05:01')
    const live = await (await refreshed).json()
    expect(live.total).toBe(total)
    expect(live.offline).toBeUndefined()
    await expect(app.getByText(NOTE)).toHaveCount(0)
    await list.evaluate(el => el.scrollTo(0, 0))
    await expect(rows.first()).toHaveText('Newest delivery')
    if (total === 101 && !cached) await expect(app.getByText('No Message Selected', { exact: true })).toBeVisible()
    await bottom()
    await expect(rows.last()).toHaveText('Mailbox row ' + (total - 48))
    await expect(more).toBeEnabled()
    await more.click()
    await bottom()
    await expect(rows.last()).toHaveText('Mailbox row ' + (total === 101 ? 3 : 1))
    if (total === 101) {
      await more.click()
      await bottom()
      await expect(rows.last()).toHaveText('Mailbox row 1')
    }
    await expect(more).toHaveCount(0)
    await expect(app.getByText('Mailbox row 2', { exact: true })).toHaveCount(0)
    const actual = await mailbox.messages('INBOX')
    expect(actual).toHaveLength(total)
    const identities = (messages: typeof original) => messages.map(({ uid, subject, flags, source }) => [uid, subject, source, flags.includes('\\Seen')])
    expect(identities(actual.slice(0, -1))).toEqual(identities(original.filter(m => m.uid !== removed.uid)))
    expect(actual.at(-1)?.subject).toBe('Newest delivery')
    expect(actual.at(-1)?.flags).not.toContain('\\Seen')
  })
}

test('paging across a disconnection uses the whole saved range even when both sources have equal totals', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(120_000)
  await mailbox.seed('INBOX', Array.from({ length: 52 }, (_, i) => ({
    subject: 'Cached range ' + (i + 1), text: 'Stored', date: new Date(Date.UTC(2025, 0, i + 1))
  })))
  const original = await mailbox.messages('INBOX')
  expect(original).toHaveLength(52)
  expect((await request.post(baseURL + '/api/offline/sync', { headers: H, data: { email: user } })).status()).toBe(202)
  await copied(request, baseURL!, user, 52)
  const rows = app.locator('.message-row .message-subject')
  const more = app.getByRole('button', { name: 'Load more' })
  const list = app.getByRole('listbox', { name: 'Messages' })
  const latest = await withPreviousCopy({ request, base: baseURL!, email: user, messages: 52, imap }, async () => {
    const removed = original.find(m => m.subject === 'Cached range 1')!
    await mailbox.with(async c => {
      const lock = await c.getMailboxLock('INBOX')
      try { expect(await c.messageDelete(String(removed.uid), { uid: true })).toBe(true) } finally { lock.release() }
    })
    await mailbox.seed('INBOX', [{ subject: 'Live arrival', text: 'New', date: new Date(Date.UTC(2025, 6, 1)) }])
    const latest = await mailbox.messages('INBOX')
    expect(latest).toHaveLength(52)
    expect(latest.some(m => m.uid === removed.uid)).toBe(false)
    expect(latest.at(-1)?.subject).toBe('Live arrival')
    await app.reload()
    await expect(rows.first()).toHaveText('Live arrival')
    await expect(app.getByText(NOTE)).toHaveCount(0)
    await settled(app)
    return latest
  }, async () => {
    const next = app.waitForResponse(r => r.url().includes('/api/messages?') && r.url().includes('offset=50'))
    await more.click()
    const page = await (await next).json()
    expect(page).toMatchObject({ offline: true, total: 52 })
    await expect(app.getByText(NOTE)).toBeVisible()
    await expect(more).toHaveCount(0)
    await settled(app)
    await list.evaluate(el => el.scrollTo(0, el.scrollHeight))
    await expect(rows.nth(-3)).toHaveText('Cached range 3')
    await expect(rows.nth(-2)).toHaveText('Cached range 2')
    await expect(rows.last()).toHaveText('Cached range 1')
    expect(page.messages).toEqual([
      expect.objectContaining({ subject: 'Cached range 2' }), expect.objectContaining({ subject: 'Cached range 1' })
    ])
    await list.evaluate(el => el.scrollTo(0, 0))
    await expect(rows.first()).toHaveText('Cached range 52')
    await expect(app.getByText('Live arrival', { exact: true })).toHaveCount(0)
  })
  expect(await mailbox.messages('INBOX')).toEqual(latest)
})
