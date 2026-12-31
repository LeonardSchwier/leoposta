import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { test, expect, IMAP_PORT, PASSWORD, TOKEN, type Mailbox } from './fixtures'
import { openPreferences, openRow, row } from './helpers-actions'
import { expectList } from './helpers-folders'
import { offlineStatus } from './helpers-offline'

const limit = 100 * 1024 * 1024
const subject = 'Large archive report'
const missing = 'This message has not been copied to this computer yet, and the mail server cannot be reached.'
const headers = { 'x-leoposta-token': TOKEN }
const imap = (action: 'stop-imap' | 'start-imap') => execFileSync('bash', ['tests/stack/stack.sh', action], { stdio: 'pipe' })

async function appendLarge(user: string) {
  const head = Buffer.from([
    'From: Reports <reports@example.test>', 'To: ' + user, 'Subject: ' + subject,
    'Message-ID: <large-offline@example.test>', 'Date: ' + new Date().toUTCString(),
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=us-ascii', '', '',
  ].join('\r\n'))
  const chunk = Buffer.from(('x'.repeat(510) + '\r\n').repeat(128))
  const size = head.length + limit
  const socket = createConnection({ host: '127.0.0.1', port: IMAP_PORT })
  socket.setTimeout(60_000, () => socket.destroy(new Error('IMAP append timed out')))
  const lines = createInterface({ input: socket, crlfDelay: Infinity })
  const reader = lines[Symbol.asyncIterator]()
  const wait = async (tag: string) => {
    for (;;) {
      const { done, value } = await reader.next()
      if (done || value.startsWith('* BYE')) throw new Error('Dovecot closed the append connection')
      if (!value.startsWith(tag + ' ') && !(tag === '+' && value === '+')) continue
      if (tag !== '+' && !value.startsWith(tag + ' OK')) throw new Error('Dovecot refused IMAP command ' + tag)
      return
    }
  }
  try {
    await wait('*')
    socket.write('a LOGIN ' + JSON.stringify(user) + ' ' + JSON.stringify(PASSWORD) + '\r\n')
    await wait('a')
    socket.write('b APPEND INBOX (\\Flagged) {' + size + '}\r\n')
    await wait('+')
    socket.write(head)
    for (let sent = 0; sent < limit; sent += chunk.length) {
      if (!socket.write(chunk)) await once(socket, 'drain')
    }
    socket.write('\r\n')
    await wait('b')
    socket.write('c LOGOUT\r\n')
    return size
  } finally {
    lines.close()
    socket.destroy()
  }
}

async function metadata(mailbox: Mailbox) {
  return mailbox.with(async (client) => {
    const box = await client.mailboxOpen('INBOX', { readOnly: true })
    expect(box.exists).toBe(1)
    const mail = await client.fetchOne('1', { uid: true, envelope: true, size: true, flags: true })
    if (!mail) throw new Error('Missing Dovecot metadata')
    return {
      uid: mail.uid, subject: mail.envelope?.subject, sender: mail.envelope?.from?.[0]?.address,
      messageId: mail.envelope?.messageId, size: mail.size, flags: [...(mail.flags ?? [])].filter((f) => f !== '\\Recent').sort(),
    }
  })
}

test.use({ allowApiErrors: [[/^GET \/api\/message\/\d+\?folder=INBOX -> 503 \{"error":"[^"]+","code":"offline_not_copied"\}$/, /^Failed to load resource: the server responded with a status of 503 \(Service Unavailable\)$/], { scope: 'test' }] })

test('a message over 100 MiB keeps its offline metadata and stays unread when its uncopied body cannot be opened', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(180_000)
  const expectedSize = await appendLarge(user)
  const before = await metadata(mailbox)
  expect(before.uid).toBeGreaterThan(0)
  expect(before).toMatchObject({ subject, sender: 'reports@example.test', messageId: '<large-offline@example.test>', size: expectedSize, flags: ['\\Flagged'] })
  expect(before.size).toBeGreaterThan(limit)
  const status = () => offlineStatus(request, baseURL!, user)
  const sync = async () => {
    const result = await request.post(baseURL + '/api/offline/sync', { headers, data: { email: user } })
    expect(result.ok()).toBe(true)
    await expect.poll(status, { timeout: 45_000 }).toMatchObject({
      state: 'idle', done: true, messages: 1, bodies: 0, bytes: 0, failed: [], error: '', messageLimit: limit,
      usage: { mail: 0, estimate: expectedSize, tooLarge: 1, folders: expect.arrayContaining([{ path: 'INBOX', messages: 1, bodies: 0, bytes: 0, tooLarge: 1 }]) },
      changes: { pending: 0, failed: 0 },
    })
  }
  await sync()
  expect(await metadata(mailbox)).toEqual(before)
  await app.reload()
  await expectList(app, [subject])
  await openPreferences(app, 'Offline')
  await expect(app.getByTestId('offline-toolarge')).toHaveText('1 message over 100.0 MB is kept without its body; it can be read while online')
  await expect(app.getByTestId('offline-mail')).toContainText('0 copied')
  await expect(app.getByTestId('offline-folders').getByText('By folder')).toBeVisible()
  await app.getByTestId('offline-folders').getByText('By folder').click()
  await expect(app.getByTestId('offline-folders')).toContainText('INBOX: 0 of 1 messages')
  imap('stop-imap')
  try {
    await app.reload()
    await expect(app.getByText('Offline — showing the copy on this computer')).toBeVisible()
    await expectList(app, [subject])
    const item = row(app, subject)
    await expect(item).toContainText('Reports')
    await expect(item).toHaveClass(/unread/)
    const path = '/api/message/' + before.uid
    const response = app.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === path)
    await openRow(app, subject)
    const unavailable = await response
    expect(new URL(unavailable.url()).searchParams.get('folder')).toBe('INBOX')
    expect(unavailable.status()).toBe(503)
    expect(await unavailable.json()).toEqual({ code: 'offline_not_copied', error: missing })
    await expect(app.locator('.message-view .load-error')).toHaveText('The message could not be loaded: ' + missing)
    await expect.soft(item).toHaveClass(/unread/)
    const list = await request.get(baseURL + '/api/messages', { headers, params: { folder: 'INBOX' } })
    expect(list.status()).toBe(200)
    const copy = await list.json()
    expect(copy).toMatchObject({ offline: true, total: 1, unreadCount: 1, messages: [{ id: String(before.uid), folder: 'INBOX', subject, fromAddress: before.sender, body: '' }] })
    expect(copy.messages[0].flags).toContain('\\Flagged')
    expect(copy.messages[0].flags).not.toContain('\\Seen')
    expect((await status()).changes).toMatchObject({ pending: 0, failed: 0 })
  } finally {
    imap('start-imap')
  }
  await sync()
  expect(await metadata(mailbox)).toEqual(before)
})
