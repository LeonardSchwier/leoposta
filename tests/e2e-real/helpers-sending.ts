import crypto from 'node:crypto'
import { simpleParser, type ParsedMail } from 'mailparser'
import { expect, type Page } from '@playwright/test'
import { Mailbox, uniqueUser, smtpLog, mbox } from './fixtures'

export async function newRecipient(prefix = 'r'): Promise<Mailbox> {
  const mb = new Mailbox(uniqueUser(prefix))
  await mb.with(async () => {})
  return mb
}

export function sha256(b: Buffer | string): string {
  return crypto.createHash('sha256').update(b).digest('hex')
}

export async function openCompose(app: Page) {
  await app.locator('.sidebar .compose-btn').click()
  await expect(app.locator('.modal.compose')).toBeVisible()
}

export async function typeRecipients(app: Page, field: 'to' | 'cc' | 'bcc', text: string) {
  const compose = app.locator('.modal.compose')
  if (field === 'cc' && !(await compose.locator('#compose-cc').isVisible())) {
    await compose.getByRole('button', { name: 'Add Cc' }).click()
  }
  if (field === 'bcc' && !(await compose.locator('#compose-bcc').isVisible())) {
    await compose.getByRole('button', { name: 'Add Bcc' }).click()
  }
  const input = compose.locator(`#compose-${field}`)
  await input.click()
  await input.pressSequentially(text)
}

export async function waitSeeded(app: Page) {
  await expect(app.locator('.modal.compose #compose-body')).toHaveAttribute('data-seeded', 'true')
}

export async function fillMessage(app: Page, subject: string, body: string) {
  const compose = app.locator('.modal.compose')
  await waitSeeded(app)
  await compose.locator('#compose-subject').fill(subject)
  const ta = compose.locator('#compose-body')
  const seeded = await ta.inputValue()
  await ta.fill(body + seeded)
}

export async function sendAndClose(app: Page) {
  await app.locator('.modal.compose').getByRole('button', { name: 'Send', exact: true }).click()
  await expect(app.locator('.modal.compose')).toHaveCount(0, { timeout: 30_000 })
}

export async function waitParsed(mb: Mailbox, folder: string, count = 1, timeout = 20_000): Promise<ParsedMail[]> {
  const msgs = await mb.waitFor(folder, (m) => (m.length >= count ? m : null), timeout)
  return Promise.all(msgs.map((m) => simpleParser(m.source ?? '', { skipHtmlToText: true })))
}

export async function sentPath(mb: Mailbox): Promise<string> {
  const f = (await mb.folders()).find((x) => x.specialUse === '\\Sent')
  if (!f) throw new Error('no \\Sent mailbox')
  expect(f.path).toBe(mbox('Sent'))
  return f.path
}

export async function envelopesFor(subject: string) {
  const out: { from: string; to: string[]; raw: string; parsed: ParsedMail }[] = []
  for (const e of smtpLog()) {
    const parsed = await simpleParser(e.raw)
    if (parsed.subject === subject) out.push({ ...e, parsed })
  }
  return out
}

export function addrs(v: ParsedMail['to']): string[] {
  if (!v) return []
  const list = Array.isArray(v) ? v : [v]
  return list.flatMap((a) => a.value.map((x) => (x.address ?? '').toLowerCase()))
}

export function names(v: ParsedMail['to']): string[] {
  if (!v) return []
  const list = Array.isArray(v) ? v : [v]
  return list.flatMap((a) => a.value.map((x) => x.name ?? ''))
}

export async function openMessage(app: Page, subject: string) {
  await app.locator('.message-list').getByText(subject, { exact: true }).first().click({ position: { x: 2, y: 2 } })
  await expect(app.locator('.message-view .message-subject')).toHaveText(subject)
}

export function unique(label: string): string {
  return `${label} ${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`
}
