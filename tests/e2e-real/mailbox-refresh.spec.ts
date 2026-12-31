import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { openMailbox, openRow, contextAction, row } from './helpers-actions'
import { settled } from './settled'
import { Dav } from './dav'

async function holdResponse(app: Page, pattern: string) {
  let release!: () => void
  const pause = new Promise<void>(r => { release = r })
  let ready = false
  await app.route(pattern, async route => {
    const response = await route.fetch()
    ready = true
    await pause
    await route.fulfill({ response })
  }, { times: 1 })
  return { release, wait: () => expect.poll(() => ready, { timeout: 20_000 }).toBe(true) }
}

async function snooze(app: Page, subject: string) {
  await openRow(app, subject)
  await app.locator('.message-view').getByRole('button', { name: 'Snooze' }).click()
  await app.getByRole('menuitem', { name: /^Tomorrow morning/ }).click()
  await expect(row(app, subject)).toHaveCount(0)
}

test('releasing an old inbox refresh after snoozing cannot restore the moved row', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Stale row', text: 'Read once', flags: ['\\Seen'] }])
  await app.evaluate(() => localStorage.setItem('leoposta:refreshInterval', '5m'))
  await app.clock.install()
  await app.reload()
  await expect(row(app, 'Stale row')).toBeVisible()
  await settled(app)
  const pending = await holdResponse(app, '**/api/messages?**')
  try {
    await mailbox.seed('INBOX', [{ subject: 'New arrival' }])
    await app.clock.fastForward('05:01')
    await pending.wait()
    await snooze(app, 'Stale row')
    await mailbox.waitFor('Snoozed', m => m.some(x => x.subject === 'Stale row'))
  } finally { pending.release() }
  await settled(app)
  await expect(row(app, 'Stale row')).toHaveCount(0)
  expect((await mailbox.messages('INBOX')).map(m => m.subject)).toEqual(['New arrival'])
})

test('Wake Now completing in a different folder preserves its matching UID', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Wake later' }])
  await mailbox.seed('Archive', [{ subject: 'Keep in Archive' }])
  await app.reload()
  await snooze(app, 'Wake later')
  await app.reload()
  await app.locator('.sidebar').getByRole('button', { name: /Snoozed/ }).click()
  await openRow(app, 'Wake later')
  expect((await mailbox.messages('Snoozed'))[0].uid).toBe((await mailbox.messages('Archive'))[0].uid)
  const pending = await holdResponse(app, '**/api/snoozed/*/wake')
  try {
    await app.getByRole('button', { name: 'Wake Now' }).click()
    await pending.wait()
    await openMailbox(app, 'Archive')
    await openRow(app, 'Keep in Archive')
  } finally { pending.release() }
  await settled(app)
  await expect(row(app, 'Keep in Archive')).toHaveClass(/selected/)
  expect((await mailbox.messages('Archive')).map(m => m.subject)).toEqual(['Keep in Archive'])
  expect((await mailbox.messages('INBOX')).map(m => m.subject)).toEqual(['Wake later'])
})

test('a new snooze time replaces an earlier choice and the selected message can still wake', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Another time' }])
  await app.reload()
  await snooze(app, 'Another time')
  await app.reload()
  await app.locator('.sidebar').getByRole('button', { name: /Snoozed/ }).click()
  await openRow(app, 'Another time')
  const banner = app.locator('.message-view').getByText(/^Snoozed until/).first()
  await expect(banner).toBeVisible()
  const before = await banner.textContent()
  await app.locator('.message-view').getByRole('button', { name: 'Snooze' }).click()
  await app.getByRole('menuitem', { name: /In 3 hours/ }).click()
  await expect(banner).not.toHaveText(before!)
  await expect(app.getByRole('button', { name: 'Wake Now' })).toBeVisible()
  await app.getByRole('button', { name: 'Wake Now' }).click()
  await mailbox.waitFor('INBOX', m => m.some(x => x.subject === 'Another time'))
  expect(await mailbox.messages('Snoozed')).toHaveLength(0)
})

const more = Array.from({ length: 50 }, (_, i) => ({ subject: `Later row ${i}`, from: 'other@example.test' }))

test('a refresh during Load more shows both the requested page and new mail', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Earlier page', date: new Date(Date.UTC(2020, 0, 1)) }, ...more])
  await app.evaluate(() => localStorage.setItem('leoposta:refreshInterval', '5m'))
  await app.clock.install()
  await app.reload()
  const load = app.getByRole('button', { name: 'Load more' })
  await expect(load).toBeVisible()
  await settled(app)
  const pending = await holdResponse(app, '**/api/messages?*offset=50*')
  try {
    await load.click()
    await pending.wait()
    await mailbox.seed('INBOX', [{ subject: 'Arrived while loading', date: new Date(Date.UTC(2035, 0, 1)) }])
    const refreshed = app.waitForResponse(r => r.url().endsWith('/api/folders'))
    await app.clock.fastForward('05:01')
    await refreshed
  } finally { pending.release() }
  await settled(app)
  await expect(row(app, 'Earlier page')).toBeAttached()
  await expect(load).toHaveCount(0)
  await app.getByRole('listbox', { name: 'Messages' }).evaluate(el => el.scrollTo(0, 0))
  await expect(row(app, 'Arrived while loading')).toBeVisible()
  expect(await mailbox.messages('INBOX')).toHaveLength(52)
})

test('an inbox flag request does not hide a matching UID on the next Archive page', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Star this' }])
  await mailbox.seed('Archive', [{ subject: 'Earlier archived mail' }, ...more])
  await app.reload()
  const pending = await holdResponse(app, '**/api/message/*/flags')
  try {
    await contextAction(app, 'Star this', 'Star')
    await pending.wait()
    await openMailbox(app, 'Archive')
    await app.getByRole('button', { name: 'Load more' }).click()
    await expect(row(app, 'Earlier archived mail')).toBeAttached()
  } finally { pending.release() }
  await mailbox.waitFor('INBOX', m => m[0]?.flags.includes('\\Flagged'))
  expect((await mailbox.messages('Archive'))[0].flags).not.toContain('\\Flagged')
})

test('a contact message keeps its loaded body when its own folder page arrives', async ({ app, user, mailbox }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('contacts', 'Contacts')
  await dav.put(`${book}erika.vcf`, ['BEGIN:VCARD', 'VERSION:3.0', 'UID:erika', 'FN:Erika Muster', 'EMAIL:erika@example.test', 'END:VCARD', ''].join('\r\n'), 'text/vcard')
  await mailbox.seed('Archive', [{ subject: 'Past note', from: 'erika@example.test', text: 'Keep this body' }, { subject: 'Another archived message', from: 'other@example.test' }, ...more])
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await app.getByRole('button', { name: 'All mail with Erika Muster' }).click()
  await app.getByRole('dialog', { name: 'Mail with Erika Muster' }).getByRole('button', { name: /Past note/ }).click()
  const reader = app.locator('.message-view')
  await expect(reader).toContainText('Keep this body')
  await app.getByRole('button', { name: 'Load more' }).click()
  await settled(app)
  await expect(reader).toContainText('Keep this body')
  expect((await mailbox.messages('Archive'))[0].flags).toContain('\\Seen')
})

test('returning to Inbox shows a pending star even before its request reaches IMAP', async ({ mailbox, app }) => {
  await mailbox.seed('INBOX', [{ subject: 'Pending inbox star' }])
  await mailbox.seed('Archive', [{ subject: 'Other folder' }])
  await app.reload()
  const path = '**/api/message/*/flags'
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await app.route(path, async route => {
    await pending
    await route.continue()
  }, { times: 1 })
  const star = row(app, 'Pending inbox star').locator('.star-btn')
  const held = app.waitForRequest(path)
  try {
    await star.click()
    await held
    await expect(star).toHaveAttribute('aria-pressed', 'true')
    await openMailbox(app, 'Archive')
    await expect(row(app, 'Other folder').locator('.star-btn')).toHaveAttribute('aria-pressed', 'false')
    await openMailbox(app, 'Inbox')
    await expect(star).toHaveAttribute('aria-pressed', 'true')
    expect((await mailbox.messages('INBOX'))[0].flags).not.toContain('\\Flagged')
  } finally { release() }
  await settled(app)
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  const inbox = await mailbox.messages('INBOX')
  const archive = await mailbox.messages('Archive')
  expect(inbox).toHaveLength(1)
  expect(archive).toHaveLength(1)
  expect(inbox[0].flags).toContain('\\Flagged')
  expect(inbox[0].flags).not.toContain('\\Seen')
  expect(archive[0].flags).not.toContain('\\Flagged')
})
