import { execFileSync } from 'node:child_process'
import { test, expect, smtpLog, TOKEN } from './fixtures'
import { expectList, specialItem } from './helpers-folders'
import { Dav } from './dav'
import contract from '../../docs/contracts/account-status.json' with { type: 'json' }
import { copied, davCopied, offlineStatus, withPreviousCopy } from './helpers-offline'
import { openPreferences } from './helpers-actions'

const H = { 'x-leoposta-token': TOKEN }
const imap = (cmd: 'stop-imap' | 'start-imap') => execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' })

test.use({ allowApiErrors: [/api\/idle/] })

test('Account Health names a broken outgoing server, opens the account settings, and reports it fixed', async ({ app, request, baseURL, user }) => {
  const url = `${baseURL}/api/accounts/${encodeURIComponent(user)}`
  const original = (await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json() as { smtpPort: number }[])[0].smtpPort
  await openPreferences(app, 'Account Health')
  const card = app.getByTestId('health-account')
  await expect(card).toContainText(user)
  await expect(card).toContainText('Sign-in for mail and sending works')

  expect((await request.put(url, { headers: H, data: { smtpPort: 1 } })).status()).toBe(200)
  await card.getByRole('button', { name: 'Check Again' }).click()
  await expect(app.getByTestId('health-smtp')).toContainText('The outgoing server cannot be reached')
  await expect(app.getByTestId('health-smtp')).toContainText('connection refused')
  await app.getByTestId('health-smtp').getByRole('button', { name: 'Account Settings' }).click()
  await expect(app.getByRole('tab', { name: 'Accounts', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(app.getByRole('dialog', { name: 'Preferences' }).getByLabel('Email', { exact: false }).first()).toHaveValue(user)

  expect((await request.put(url, { headers: H, data: { smtpPort: original } })).status()).toBe(200)
  await app.getByRole('tab', { name: 'Account Health', exact: true }).click()
  await card.getByRole('button', { name: 'Check Again' }).click()
  await expect(card).toContainText('Sign-in for mail and sending works')
  await expect(app.getByTestId('health-smtp')).toHaveCount(0)
})

test('Account Health resumes a paused account', async ({ app, request, baseURL, user }) => {
  expect((await request.post(`${baseURL}/api/offline/pause`, { headers: H, data: { email: user, paused: true } })).status()).toBe(200)
  expect((await offlineStatus(request, baseURL!, user) as { paused?: string }).paused).toBe('user')
  await openPreferences(app, 'Account Health')
  await app.getByTestId('health-paused').getByRole('button', { name: 'Resume' }).click()
  await expect(app.getByTestId('health-paused')).toHaveCount(0)
  await expect.poll(async () => (await offlineStatus(request, baseURL!, user) as { paused?: string }).paused).not.toBe('user')
})

test('Account Health reports stopped mail copying and Sync Now repairs it', async ({ app, request, baseURL, user }) => {
  test.setTimeout(150_000)
  expect((await request.post(`${baseURL}/api/offline/sync`, { headers: H, data: { email: user } })).status()).toBe(202)
  await expect.poll(async () => (await offlineStatus(request, baseURL!, user)).state, { timeout: 60_000 }).toBe('idle')
  imap('stop-imap')
  try {
    expect((await request.post(`${baseURL}/api/offline/sync`, { headers: H, data: { email: user } })).status()).toBe(202)
    await expect.poll(async () => (await offlineStatus(request, baseURL!, user)).state, { timeout: 60_000 }).toBe('error')
    await openPreferences(app, 'Account Health')
    await expect(app.getByTestId('health-sync')).toContainText('Mail is not being copied')
    await expect(app.getByTestId('health-imap')).toContainText('The mail server cannot be reached')
  } finally {
    imap('start-imap')
  }
  await app.getByTestId('health-sync').getByRole('button', { name: 'Sync Now' }).click()
  await expect(app.getByTestId('health-sync')).toHaveCount(0)
  await expect.poll(async () => (await offlineStatus(request, baseURL!, user)).state, { timeout: 60_000 }).toBe('idle')
})

test('Account Health shows changes the server refused and dismisses them', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(150_000)
  const base = baseURL!
  const day = (n: number) => new Date(Date.UTC(2024, 0, n, 10))
  await mailbox.seed('INBOX', ['Alpha', 'Bravo'].map((subject, i) => ({ subject, text: `${subject} text`, date: day(2 - i) })))
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 2)
  await app.reload()
  await expectList(app, ['Alpha', 'Bravo'])
  await withPreviousCopy({ request, base, email: user, messages: 2, imap }, async () => {
    await mailbox.with(async (c) => {
      const lock = await c.getMailboxLock('INBOX')
      try { expect(await c.messageDelete({ subject: 'Bravo' }, { uid: false })).toBe(true) } finally { lock.release() }
    })
  }, async () => {
    await app.reload()
    await expectList(app, ['Alpha', 'Bravo'])
    await app.locator('.message-row', { hasText: 'Bravo' }).click()
    await expect(app.locator('.message-content')).toContainText('Bravo text')
    await app.keyboard.press('s')
    await expect(app.getByTestId('offline-line')).toHaveText('2 changes wait for the server')
  })
  await specialItem(app, 'Sent').click()
  await specialItem(app, 'Inbox').click()
  await expect.poll(async () => (await offlineStatus(request, base, user)).changes, { timeout: 30_000 }).toMatchObject({ failed: 2 })

  await openPreferences(app, 'Account Health')
  await expect(app.getByTestId('health-changes')).toContainText('2 changes could not be sent')
  await app.getByTestId('health-changes').getByRole('button', { name: 'Show Changes' }).click()
  await expect(app.getByTestId('offline-failed')).toBeVisible()
  await app.getByRole('tab', { name: 'Account Health', exact: true }).click()
  await app.getByTestId('health-changes').getByRole('button', { name: 'Dismiss' }).click()
  await expect(app.getByTestId('health-changes')).toHaveCount(0)
  await expect.poll(async () => (await offlineStatus(request, base, user)).changes.failed).toBe(0)
})

test('Account Health keeps a DAV failure visible until recovery without changing contacts, reading mail or sending', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(150_000)
  const base = baseURL!
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('contacts', 'Contacts')
  const path = book + 'check.vcf'
  await dav.put(path, ['BEGIN:VCARD', 'VERSION:3.0', 'UID:check', 'FN:Check', 'EMAIL:check@example.test', 'END:VCARD', ''].join('\r\n'), 'text/vcard')
  const versions = async () => {
    const response = await dav.req('PROPFIND', path, '<propfind xmlns="DAV:"><prop><getetag/></prop></propfind>', { Depth: '0', 'Content-Type': 'application/xml' })
    expect(response.status).toBe(207)
    return [...response.text.matchAll(/<(?:\w+:)?getetag>([^<]+)<\//gi)].map(match => match[1])
  }
  const original = await dav.list(book)
  expect(Object.keys(original)).toEqual([path])
  const etags = await versions()
  expect(etags).toHaveLength(1)
  await mailbox.seed('INBOX', ['First check', 'Second check'].map(subject => ({ subject, text: subject })))
  const incoming = await mailbox.messages('INBOX')
  const { unread, delivered, davWrites } = contract.afterCheck
  expect(incoming).toHaveLength(contract.mail.listed)
  expect(incoming.filter(message => !message.flags.includes('\\Seen'))).toHaveLength(unread)
  const before = smtpLog().length
  const sync = async () => {
    expect((await request.post(base + '/api/offline/sync', { headers: H, data: { email: user } })).status()).toBe(202)
  }
  await sync()
  await copied(request, base, user, incoming.length)
  await davCopied(request, base, user, { events: 0, contacts: 1 })
  await openPreferences(app, 'Account Health')
  const card = app.getByTestId('health-account')
  await expect(card).toContainText('Sign-in for mail and sending works')
  const issue = card.getByTestId('health-dav')
  const retry = issue.getByRole('button', { name: 'Sync Now' })
  const access = (cmd: 'stop-dav' | 'start-dav') => execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' })
  try {
    access('stop-dav')
    await sync()
    await expect(issue).toContainText('Calendars and contacts do not sync', { timeout: 30_000 })
    const checked = app.waitForResponse(response => response.url().endsWith('/api/accounts/' + encodeURIComponent(user) + '/check') && response.request().method() === 'POST')
    await card.getByRole('button', { name: 'Check Again' }).click()
    expect(await (await checked).json()).toMatchObject({ ok: true })
    await expect(retry).toBeEnabled()
    await expect(card.locator('.health-issue')).toHaveCount(1)
    await expect(issue).toContainText('Calendars and contacts do not sync')
  } finally {
    access('start-dav')
  }
  await retry.click()
  await expect(card).toContainText('Sign-in for mail and sending works', { timeout: 30_000 })
  await expect(issue).toHaveCount(0)
  await davCopied(request, base, user, { events: 0, contacts: 1 })
  expect(await dav.list(book)).toEqual(original)
  const current = await versions()
  expect(current.filter(tag => !etags.includes(tag))).toHaveLength(davWrites)
  expect(current).toEqual(etags)
  expect((await mailbox.messages('INBOX')).map(({ uid, flags }) => [uid, flags.includes('\\Seen')])).toEqual(incoming.map(({ uid }) => [uid, false]))
  expect(smtpLog().length - before).toBe(delivered)
})
