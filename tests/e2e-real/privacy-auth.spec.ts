import { test, expect } from './fixtures'
import { appendRaw, openMessage, rawMessage } from './helpers-reading'
import { openPreferences } from './helpers-actions'

const RECEIVED = 'Received: from mx.mailhost.test by imap.mailhost.test with LMTP; Tue, 8 Dec 2026 10:00:00 +0000'
const authMail = (self: string, subject: string, from: string, ...headers: string[]) =>
  rawMessage({ self, subject, from, headers: [...headers, 'Content-Type: text/plain; charset=utf-8'], body: `Body of ${subject}` })

test('authentication warnings: verified shield, DMARC failure banner, a forged pass shows nothing, a spoofed display name is flagged; switched off all is quiet', async ({ app, mailbox, user }) => {
  await appendRaw(mailbox, 'INBOX', [
    authMail(user, 'Signed order', 'Shop <orders@shop.test>', RECEIVED, 'Authentication-Results: mx.mailhost.test; spf=pass smtp.mailfrom=shop.test; dkim=pass header.d=shop.test; dmarc=pass header.from=shop.test'),
    authMail(user, 'Failed check', 'Bank <alerts@bank.test>', RECEIVED, 'Authentication-Results: mx.mailhost.test; spf=fail smtp.mailfrom=bank.test; dkim=none; dmarc=fail (p=reject) header.from=bank.test'),
    authMail(user, 'Forged pass', 'Bank <alerts@bank.test>', RECEIVED, 'Authentication-Results: mx.evil.test; dmarc=pass header.from=bank.test'),
    authMail(user, 'Spoofed name', '"service@payments.test" <x@evil.test>'),
  ])

  await openMessage(app, 'Signed order')
  await expect(app.getByRole('img', { name: 'Verified sender (DMARC)' })).toBeVisible()
  await expect(app.locator('.message-view .sender')).toHaveText('From: Shop <orders@shop.test>')
  await expect(app.getByTestId('auth-warning')).toHaveCount(0)

  await openMessage(app, 'Failed check')
  await expect(app.getByTestId('auth-warning')).toHaveText('The sender could not be verified (DMARC failed). This mail may not be from alerts@bank.test.')
  await expect(app.getByRole('img', { name: /Verified sender/ })).toHaveCount(0)

  await openMessage(app, 'Forged pass')
  await expect(app.locator('.message-content')).toContainText('Body of Forged pass')
  await expect(app.getByRole('img', { name: /Verified sender/ })).toHaveCount(0)
  await expect(app.getByTestId('auth-warning')).toHaveCount(0)

  await openMessage(app, 'Spoofed name')
  await expect(app.getByTestId('auth-warning')).toHaveText('The name shows service@payments.test, but this mail comes from x@evil.test.')

  await openPreferences(app, 'Privacy & Safety')
  const saved = app.waitForResponse((r) => r.url().endsWith('/api/preferences') && r.request().method() === 'PUT')
  await app.getByLabel('Authentication warnings').uncheck()
  expect((await saved).status()).toBe(200)
  await app.getByRole('button', { name: 'Close preferences' }).click()
  await openMessage(app, 'Failed check', { reload: false })
  await expect(app.locator('.message-content')).toContainText('Body of Failed check')
  await expect(app.getByTestId('auth-warning')).toHaveCount(0)
  await openMessage(app, 'Signed order', { reload: false })
  await expect(app.locator('.message-content')).toContainText('Body of Signed order')
  await expect(app.getByRole('img', { name: /Verified sender/ })).toHaveCount(0)
  await app.reload()
  await openMessage(app, 'Spoofed name')
  await expect(app.locator('.message-content')).toContainText('Body of Spoofed name')
  await expect(app.getByTestId('auth-warning')).toHaveCount(0)
})
