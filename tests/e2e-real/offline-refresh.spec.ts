import { settled } from './settled'
import { execFileSync } from 'node:child_process'
import { test, expect, TOKEN, Mailbox, uniqueUser, accountBody } from './fixtures'
import { row } from './helpers-actions'
import { expectList, expectMessageWindow } from './helpers-folders'
import { copied } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }
const NOTE = 'Offline — showing the copy on this computer'
const imap = (cmd: 'stop-imap' | 'start-imap') => execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' })

test('changing accounts after an offline listing never starts a sync for the new account', async ({ app, request, baseURL, user, mailbox }) => {
  const other = new Mailbox(uniqueUser('second'))
  await mailbox.seed('INBOX', [{ subject: 'Primary', text: 'First mailbox' }])
  await other.seed('INBOX', [{ subject: 'Secondary', text: 'Second mailbox' }])
  const first = await mailbox.messages('INBOX')
  const second = await other.messages('INBOX')
  expect((await request.post(baseURL + '/api/accounts', { headers: H, data: accountBody(other.email) })).status()).toBe(200)
  const accounts = await (await request.get(baseURL + '/api/accounts', { headers: H })).json()
  const otherId = accounts.find((a: { email: string }) => a.email === other.email).id
  expect((await request.post(baseURL + '/api/offline/sync', { headers: H, data: { email: user } })).status()).toBe(202)
  await copied(request, baseURL!, user, 1)
  imap('stop-imap')
  try {
    await app.reload()
    await expectList(app, ['Primary'])
    await expect(app.getByText(NOTE)).toBeVisible()
    await settled(app)
  } finally {
    imap('start-imap')
  }
  const syncs: string[] = []
  app.on('request', req => {
    if (new URL(req.url()).pathname === '/api/offline/sync' && req.method() === 'POST') syncs.push(req.headers()['x-account'])
  })
  await app.getByLabel('Account', { exact: true }).selectOption(otherId)
  await expectList(app, ['Secondary'])
  await settled(app)
  await expect(app.getByText(NOTE)).toHaveCount(0)
  expect(syncs).toEqual([])
  expect((await (await request.get(baseURL + '/api/active-account', { headers: H })).json()).email).toBe(other.email)
  expect(await mailbox.messages('INBOX')).toEqual(first)
  expect(await other.messages('INBOX')).toEqual(second)
})

test('an interrupted change of date order keeps the page and its original direction', async ({ app, mailbox }) => {
  const subjects = Array.from({ length: 51 }, (_, i) => 'Dated message ' + (i + 1))
  await mailbox.seed('INBOX', subjects.map((subject, i) => ({
    subject, text: subject, date: new Date(Date.UTC(2025, 0, i + 1))
  })))
  const original = await mailbox.messages('INBOX')
  expect(original).toHaveLength(51)
  await app.reload()
  const rows = app.locator('.message-row .message-subject')
  const more = app.getByRole('button', { name: 'Load more' })
  const newest = app.getByRole('button', { name: 'Sort by date, newest first' })
  await expect(rows.first()).toHaveText('Dated message 51')
  await expect(more).toBeEnabled()
  await app.route('**/api/messages?folder=INBOX&limit=50&order=asc', async route => {
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    expect(await response.json()).toMatchObject({ total: 51 })
    await route.fulfill({ status: 200, contentType: 'application/json', body: (await response.text()).trimEnd().slice(0, -1) })
  }, { times: 1 })
  await newest.click()
  await expect(app.locator('.error-text')).toBeVisible()
  await expect(rows.first()).toHaveText('Dated message 51')
  await expect(newest).toBeVisible()
  await expect(more).toBeEnabled()
  const next = app.waitForResponse(r => r.url().includes('/api/messages?') && r.url().includes('offset=50'))
  await more.click()
  expect(new URL((await next).url()).searchParams.has('order')).toBe(false)
  await expect(more).toHaveCount(0)
  await app.getByRole('listbox', { name: 'Messages' }).evaluate(el => el.scrollTo(0, el.scrollHeight))
  await expect(rows.last()).toHaveText('Dated message 1')
  expect(await mailbox.messages('INBOX')).toEqual(original)
})

test('loading the last page after a deletion closes the gap and stays correct after refresh', async ({ app, mailbox }) => {
  test.setTimeout(120_000)
  await mailbox.seed('INBOX', Array.from({ length: 102 }, (_, i) => ({
    subject: 'Paged mail ' + (i + 1), text: 'Mail', date: new Date(Date.UTC(2025, 0, i + 1)),
    flags: i === 2 || i === 3 ? ['\\Seen'] : []
  })))
  async function snapshot() {
    return (await mailbox.messages('INBOX')).map(({ uid, subject, flags }) => ({
      uid, subject, flags: flags.filter(flag => flag !== '\\Recent').sort()
    }))
  }
  const original = await snapshot()
  expect(original).toHaveLength(102)
  expect(original.filter(m => m.flags.includes('\\Seen')).map(m => m.subject)).toEqual(['Paged mail 3', 'Paged mail 4'])
  const removed = original[2]
  expect(removed.subject).toBe('Paged mail 3')
  const remaining = original.filter(m => m.uid !== removed.uid)
  await app.evaluate(() => localStorage.setItem('leoposta:refreshInterval', '5m'))
  await app.clock.install()
  await app.reload()
  const list = app.getByRole('listbox', { name: 'Messages' })
  const rows = list.locator('.message-row .message-subject')
  const more = app.getByRole('button', { name: 'Load more' })
  await expect(rows.first()).toHaveText('Paged mail 102')
  await more.click()
  await settled(app)
  await list.evaluate(el => el.scrollTo(0, el.scrollHeight))
  await expect(rows.last()).toHaveText(removed.subject)
  await expect(more).toBeEnabled()
  const kept = row(app, 'Paged mail 4')
  const selected = list.locator('.message-row[aria-selected="true"] .message-subject')
  await rows.last().click({ modifiers: ['Control'] })
  await kept.locator('.message-subject').click({ modifiers: ['Control'] })
  await settled(app)
  await expect(selected).toHaveText(['Paged mail 4', removed.subject])
  expect(await snapshot()).toEqual(original)
  await mailbox.with(async c => {
    const lock = await c.getMailboxLock('INBOX')
    try { expect(await c.messageDelete(String(removed.uid), { uid: true })).toBe(true) } finally { lock.release() }
  })
  async function checkRows() {
    await settled(app)
    await expect(more).toHaveCount(0)
    const subjects = new Set<string>()
    const selection = new Set<string>()
    const { height, step } = await list.evaluate(el => ({ height: el.scrollHeight, step: el.clientHeight }))
    expect(step).toBeGreaterThan(0)
    const rowHeight = await list.locator('.message-row').first().evaluate(el => el.getBoundingClientRect().height)
    expect(rowHeight).toBeGreaterThan(0)
    const visible = Math.ceil(step / rowHeight)
    const expected = remaining.map(m => m.subject).reverse()
    for (let y = 0; y < height; y += step) {
      await list.evaluate((el, top) => el.scrollTo(0, top), y)
      await settled(app)
      const offset = Math.floor(Math.min(y, height - step) / rowHeight)
      const { rendered } = await expectMessageWindow(rows, expected, offset, visible)
      for (const subject of rendered) subjects.add(subject)
      for (const subject of await selected.allTextContents()) selection.add(subject.trim())
    }
    expect([...subjects]).toEqual(remaining.map(m => m.subject).reverse())
    expect([...selection]).toEqual(['Paged mail 4'])
    await expect(app.locator('.message-view .message-subject')).toHaveText('Paged mail 4')
    expect(await snapshot()).toEqual(remaining)
  }
  await more.click()
  await checkRows()
  const refreshed = app.waitForResponse(r => r.url().includes('/api/messages?') && !r.url().includes('offset='))
  await app.clock.fastForward('05:01')
  expect((await (await refreshed).json()).total).toBe(101)
  await checkRows()
})

test('a pending star survives a new arrival during paging and the next refresh', async ({ app, mailbox }) => {
  test.setTimeout(120_000)
  await mailbox.seed('INBOX', Array.from({ length: 51 }, (_, i) => ({
    subject: 'Star page ' + (i + 1), text: 'Mail', date: new Date(Date.UTC(2025, 0, i + 1))
  })))
  const before = await mailbox.messages('INBOX')
  expect(before).toHaveLength(51)
  const target = before[50]
  expect(target.flags).not.toContain('\\Flagged')
  await app.evaluate(() => localStorage.setItem('leoposta:refreshInterval', '5m'))
  await app.clock.install()
  await app.reload()
  const list = app.getByRole('listbox', { name: 'Messages' })
  const rows = list.locator('.message-row .message-subject')
  const more = app.getByRole('button', { name: 'Load more' })
  const star = row(app, target.subject).locator('.star-btn')
  await expect(rows.first()).toHaveText(target.subject)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const path = '**/api/message/' + target.uid + '/flags'
  await app.route(path, async route => {
    await gate
    await route.continue()
  }, { times: 1 })
  async function checkStar() {
    await list.evaluate(el => el.scrollTo(0, 0))
    await expect(rows.first()).toHaveText('New while starring')
    await expect(rows.nth(1)).toHaveText(target.subject)
    await expect(star).toHaveAttribute('aria-pressed', 'true')
    await expect(more).toHaveCount(0)
  }
  try {
    const pending = app.waitForRequest(path)
    await star.click()
    await pending
    await expect(star).toHaveAttribute('aria-pressed', 'true')
    await mailbox.seed('INBOX', [{ subject: 'New while starring', text: 'New', date: new Date(Date.UTC(2025, 6, 1)) }])
    const next = app.waitForResponse(r => r.url().includes('/api/messages?') && r.url().includes('offset=50'))
    await more.click()
    expect((await (await next).json()).total).toBe(52)
    await expect(more).toHaveCount(0)
    await checkStar()
    expect((await mailbox.messages('INBOX')).find(m => m.uid === target.uid)?.flags).not.toContain('\\Flagged')
  } finally { release() }
  await settled(app)
  await checkStar()
  const refreshed = app.waitForResponse(r => r.url().includes('/api/messages?') && !r.url().includes('offset='))
  await app.clock.fastForward('05:01')
  expect((await (await refreshed).json()).total).toBe(52)
  await settled(app)
  await checkStar()
  const actual = await mailbox.messages('INBOX')
  expect(actual).toHaveLength(52)
  expect(actual.filter(m => m.flags.includes('\\Flagged')).map(m => m.uid)).toEqual([target.uid])
  expect(actual.every(m => !m.flags.includes('\\Seen'))).toBe(true)
})

test('oldest first rechecks a later live page when a different message takes a removed row’s place', async ({ app, mailbox }) => {
  test.setTimeout(120_000)
  const total = 52
  await mailbox.seed('INBOX', Array.from({ length: total }, (_, i) => ({
    subject: 'Oldest first ' + (i + 1), text: 'Mail', date: new Date(Date.UTC(2025, 0, i + 1))
  })))
  const original = await mailbox.messages('INBOX')
  const gone = original.find(m => m.subject === 'Oldest first 51')!
  await app.evaluate(() => localStorage.setItem('leoposta:refreshInterval', '5m'))
  await app.clock.install()
  await app.reload()
  const rows = app.locator('.message-row .message-subject')
  await expect(rows.first()).toHaveText('Oldest first 52')
  await app.getByRole('button', { name: 'Sort by date' }).click()
  await expect(rows.first()).toHaveText('Oldest first 1')
  const more = app.getByRole('button', { name: 'Load more' })
  await more.click()
  await expect(more).toHaveCount(0)
  const list = app.getByRole('listbox', { name: 'Messages' })
  await list.evaluate(el => el.scrollTo(0, el.scrollHeight))
  await expect(rows.nth(-2)).toHaveText('Oldest first 51')
  await expect(rows.last()).toHaveText('Oldest first 52')
  await settled(app)
  await mailbox.with(async c => {
    const lock = await c.getMailboxLock('INBOX')
    try { expect(await c.messageDelete(String(gone.uid), { uid: true })).toBe(true) } finally { lock.release() }
  })
  await mailbox.seed('INBOX', [{ subject: 'Replacement', text: 'New', date: new Date(Date.UTC(2025, 6, 1)) }])
  const loaded = app.waitForResponse(r => r.url().includes('/api/messages?') && r.url().includes('order=asc'))
  await app.clock.fastForward('05:01')
  expect((await (await loaded).json()).total).toBe(total)
  await settled(app)
  await list.evaluate(el => el.scrollTo(0, el.scrollHeight))
  await expect(rows.last()).toHaveText('Replacement')
  await expect(rows.nth(-2)).toHaveText('Oldest first 52')
  await expect(app.getByText('Oldest first 51', { exact: true })).toHaveCount(0)
  await expect(more).toHaveCount(0)
  const actual = await mailbox.messages('INBOX')
  expect(actual).toHaveLength(total)
  expect(actual.slice(0, -1)).toEqual(original.filter(m => m.uid !== gone.uid))
  expect(actual.at(-1)?.subject).toBe('Replacement')
  expect(actual.at(-1)?.flags).not.toContain('\\Seen')
})

test('a range reload drops the selection of a removed open message before the next action', async ({ app, mailbox }) => {
  test.setTimeout(120_000)
  await mailbox.seed('INBOX', Array.from({ length: 51 }, (_, i) => ({
    subject: 'Selection ' + (i + 1), text: 'Mail', date: new Date(Date.UTC(2025, 0, i + 1)),
    flags: i === 50 ? ['\\Seen'] : []
  })))
  const original = await mailbox.messages('INBOX')
  const gone = original[50]
  expect(gone.subject).toBe('Selection 51')
  await app.evaluate(() => localStorage.setItem('leoposta:refreshInterval', 'off'))
  await app.reload()
  const list = app.getByRole('listbox', { name: 'Messages' })
  const more = app.getByRole('button', { name: 'Load more' })
  await row(app, gone.subject).locator('.message-subject').click()
  await expect(app.locator('.message-view .message-subject')).toHaveText(gone.subject)
  await settled(app)
  await mailbox.with(async c => {
    const lock = await c.getMailboxLock('INBOX')
    try { expect(await c.messageDelete(String(gone.uid), { uid: true })).toBe(true) } finally { lock.release() }
  })
  await more.click()
  await expect(more).toHaveCount(0)
  await list.evaluate(el => el.scrollTo(0, 0))
  await expect(list.locator('.message-row .message-subject').first()).toHaveText('Selection 50')
  await expect(app.getByText('No Message Selected', { exact: true })).toBeVisible()
  await expect(list.locator('.message-row[aria-selected="true"]')).toHaveCount(0)
  expect(await mailbox.messages('INBOX')).toEqual(original.slice(0, 50))
})
