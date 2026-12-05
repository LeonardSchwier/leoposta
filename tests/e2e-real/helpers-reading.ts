import crypto from 'node:crypto'
import { expect, type Locator, type Page } from '@playwright/test'
import { mbox, type Mailbox } from './fixtures'

export function rfc822(lines: string[]): Buffer {
  return Buffer.from(lines.join('\r\n'), 'utf8')
}

export function rawMessage(opts: {
  self: string
  subject?: string
  from?: string | null
  date?: Date
  headers?: string[]
  body: string | Buffer
  messageId?: string
}): Buffer {
  const head: string[] = []
  if (opts.from !== null) head.push(`From: ${opts.from ?? 'Sender <sender@example.test>'}`)
  head.push(`To: ${opts.self}`)
  if (opts.subject !== undefined) head.push(`Subject: ${opts.subject}`)
  head.push(`Date: ${(opts.date ?? new Date()).toUTCString().replace('GMT', '+0000')}`)
  head.push(`Message-ID: ${opts.messageId ?? `<${crypto.randomBytes(8).toString('hex')}@example.test>`}`)
  head.push('MIME-Version: 1.0')
  head.push(...(opts.headers ?? []))
  const headBuf = Buffer.from(head.join('\r\n') + '\r\n\r\n', 'utf8')
  const bodyBuf = typeof opts.body === 'string' ? Buffer.from(opts.body.replace(/\r?\n/g, '\r\n'), 'utf8') : opts.body
  return Buffer.concat([headBuf, bodyBuf])
}

export async function appendRaw(mailbox: Mailbox, folder: string, sources: Buffer[], flags: string[] = []) {
  await mailbox.with(async (c) => {
    for (const s of sources) await c.append(mbox(folder), s, flags)
  })
}

export function row(page: Page, subject: string | RegExp): Locator {
  return page.locator('.message-row').filter({ hasText: subject }).first()
}

export async function openMessage(page: Page, subject: string | RegExp, opts: { reload?: boolean } = {}) {
  if (opts.reload !== false) await page.reload()
  const r = row(page, subject)
  await expect(r).toBeVisible()
  const done = page.waitForResponse((res) => /\/api\/message\/\d+\?/.test(res.url()) && res.request().method() === 'GET')
  await r.click({ position: { x: 60, y: 30 } })
  await done
  await expect(page.locator('.message-view')).toBeVisible()
  return page.locator('.message-view .message-content')
}

export async function pwned(page: Page): Promise<unknown> {
  return page.evaluate(() => (window as unknown as { __pwned?: unknown }).__pwned)
}
