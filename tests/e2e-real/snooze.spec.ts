import { test, expect, mbox, TOKEN } from './fixtures'
import { openRow, row, toast } from './helpers-actions'

const pad = (n: number) => String(n).padStart(2, '0')
const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`

test('a message is snoozed into its folder and woken again, unread', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Later please', text: 'x' }, { subject: 'Stays', text: 'y' }])
  await app.reload()
  await openRow(app, 'Later please')

  await app.locator('.message-view').getByRole('button', { name: 'Snooze' }).click()
  await app.getByRole('menu', { name: 'Snooze' }).getByRole('menuitem', { name: /^Tomorrow morning/ }).click()
  await expect(toast(app)).toContainText('Snoozed until')
  await expect(row(app, 'Later please')).toHaveCount(0)
  await mailbox.waitFor('INBOX', (m) => m.length === 1)
  await mailbox.waitFor('Snoozed', (m) => m.some((x) => x.subject === 'Later please'))

  await app.reload()
  await app.locator('.sidebar').getByRole('button', { name: /Snoozed/ }).click()
  await openRow(app, 'Later please')
  await expect(app.locator('.message-view')).toContainText('Snoozed until')
  await app.getByRole('button', { name: 'Wake Now' }).click()
  await expect(row(app, 'Later please')).toHaveCount(0)
  const back = await mailbox.waitFor('INBOX', (m) => (m.length === 2 ? m : null))
  expect(back.find((m) => m.subject === 'Later please')!.flags).not.toContain('\\Seen')
})

test('a chosen time wakes the message by itself, and a past time is refused', async ({ app, mailbox, request, baseURL, user }) => {
  await mailbox.seed('INBOX', [{ subject: 'Soon', text: 'x' }])
  await app.reload()
  await openRow(app, 'Soon')
  await app.locator('.message-view').getByRole('button', { name: 'Snooze' }).click()
  await app.getByRole('menuitem', { name: 'Pick date and time…' }).click()
  const dialog = app.getByRole('dialog', { name: 'Snooze Until' })
  await expect(dialog.getByLabel('Date and time')).toBeFocused()
  await dialog.getByLabel('Date and time').fill(local(new Date(Date.now() - 3_600_000)))
  await dialog.getByRole('button', { name: 'Snooze' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('Choose a time in the future.')
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  const headers = { 'x-leoposta-token': TOKEN, 'x-account': user }
  const [message] = (await (await request.get(`${baseURL}/api/messages?folder=INBOX`, { headers })).json()).messages
  const res = await request.post(`${baseURL}/api/message/${message.id}/snooze`, { headers, data: { folder: 'INBOX', until: new Date(Date.now() + 4000).toISOString() } })
  expect(res.status()).toBe(200)
  await mailbox.waitFor('Snoozed', (m) => m.length === 1)
  await mailbox.waitFor('INBOX', (m) => m.some((x) => x.subject === 'Soon'))
  await mailbox.waitFor('Snoozed', (m) => m.length === 0)
})

test('two copies with the same Message-ID can be woken independently', async ({ app, mailbox }) => {
  const subjects = ['First copy', 'Second copy']
  await mailbox.seed('INBOX', subjects.map(subject => ({ subject, text: subject, messageId: '<shared@example.test>' })))
  await app.reload()
  for (const subject of subjects) {
    await openRow(app, subject)
    await app.locator('.message-view').getByRole('button', { name: 'Snooze' }).click()
    await app.getByRole('menuitem', { name: /^Tomorrow morning/ }).click()
    await expect(row(app, subject)).toHaveCount(0)
  }
  await mailbox.waitFor('Snoozed', m => m.length === 2)
  await app.reload()
  await app.locator('.sidebar').getByRole('button', { name: /Snoozed/ }).click()
  for (const subject of subjects.reverse()) {
    await openRow(app, subject)
    await app.getByRole('button', { name: 'Wake Now' }).click()
    await expect(row(app, subject)).toHaveCount(0)
    await mailbox.waitFor('INBOX', m => m.some(x => x.subject === subject))
  }
  await mailbox.waitFor('Snoozed', m => m.length === 0)
})

test('identical copies with new UIDs are each shown and woken as the selected one', async ({ app, mailbox }) => {
  const subjects = ['Older twin', 'Newer twin']
  await mailbox.seed('INBOX', subjects.map((subject) => ({ subject, text: subject, messageId: '<twin@example.test>' })))
  await app.reload()
  for (const subject of subjects) {
    await openRow(app, subject)
    await app.locator('.message-view').getByRole('button', { name: 'Snooze' }).click()
    await app.getByRole('menuitem', { name: /^Tomorrow morning/ }).click()
    await expect(row(app, subject)).toHaveCount(0)
  }
  await mailbox.waitFor('Snoozed', (m) => m.length === 2)

  await mailbox.createFolder('Elsewhere')
  await mailbox.with(async (c) => {
    for (const [from, to] of [['Snoozed', 'Elsewhere'], ['Elsewhere', 'Snoozed']]) {
      const lock = await c.getMailboxLock(mbox(from))
      try {
        await c.messageMove('1:*', mbox(to))
      } finally {
        lock.release()
      }
    }
  })

  await app.reload()
  await app.locator('.sidebar').getByRole('button', { name: /Snoozed/ }).click()
  await openRow(app, 'Newer twin')
  await expect(app.locator('.message-view')).toContainText('Snoozed until')
  await app.getByRole('button', { name: 'Wake Now' }).click()
  await expect(row(app, 'Newer twin')).toHaveCount(0)
  const woken = await mailbox.waitFor('INBOX', (m) => (m.length === 1 ? m : null))
  expect(woken.map((m) => [m.subject, m.flags.includes('\\Seen')])).toEqual([['Newer twin', false]])
  expect((await mailbox.messages('Snoozed')).map((m) => m.subject)).toEqual(['Older twin'])

  await openRow(app, 'Older twin')
  await app.getByRole('button', { name: 'Wake Now' }).click()
  await mailbox.waitFor('INBOX', (m) => m.length === 2)
  await mailbox.waitFor('Snoozed', (m) => m.length === 0)
})

test('a copy snoozed again after the first one was taken out wakes at its own time', async ({ app, mailbox, request, baseURL, user }) => {
  const headers = { 'x-leoposta-token': TOKEN, 'x-account': user }
  const snoozeUntil = async (subject: string, ms: number) => {
    await mailbox.seed('INBOX', [{ subject, text: subject, messageId: '<again@example.test>' }])
    await app.reload()
    const listed = (await (await request.get(`${baseURL}/api/messages?folder=INBOX`, { headers })).json()).messages
    const { id } = listed.find((m: { subject: string }) => m.subject === subject)
    const res = await request.post(`${baseURL}/api/message/${id}/snooze`, { headers, data: { folder: 'INBOX', until: new Date(Date.now() + ms).toISOString() } })
    expect(res.status()).toBe(200)
    await mailbox.waitFor('Snoozed', (m) => m.some((x) => x.subject === subject))
  }
  const moveAll = (from: string, to: string) => mailbox.with(async (c) => {
    const lock = await c.getMailboxLock(mbox(from))
    try {
      await c.messageMove('1:*', mbox(to))
    } finally {
      lock.release()
    }
  })

  await mailbox.createFolder('Kept')
  await mailbox.createFolder('Elsewhere')
  await snoozeUntil('Taken out', 86_400_000)
  await moveAll('Snoozed', 'Kept')
  await snoozeUntil('Snoozed again', 8000)
  await moveAll('Snoozed', 'Elsewhere')
  await moveAll('Elsewhere', 'Snoozed')

  await mailbox.waitFor('INBOX', (m) => m.some((x) => x.subject === 'Snoozed again'), 30_000)
  await mailbox.waitFor('Snoozed', (m) => m.length === 0)
})
