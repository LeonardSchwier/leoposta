import { settled } from './settled'
import { execFileSync } from 'node:child_process'
import { test, expect, TOKEN } from './fixtures'
import { expectList, specialItem } from './helpers-folders'
import { copied } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }
const NOTE = 'Offline — showing the copy on this computer'
const imap = (cmd: 'stop-imap' | 'start-imap') => execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' })

test.use({ allowApiErrors: [/api\/idle/] })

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
