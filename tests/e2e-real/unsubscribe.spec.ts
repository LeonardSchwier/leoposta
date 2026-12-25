import { test, expect, smtpLog, mbox } from './fixtures'
import { openRow } from './helpers-actions'
import { sendAndClose } from './helpers-sending'

const raw = (user: string, subject: string, extra: string[], html: string) => Buffer.from([
  'From: Weekly News <news@news.example.test>',
  `To: ${user}`,
  `Subject: ${subject}`,
  `Message-ID: <${subject.replace(/\W+/g, '-')}@news.example.test>`,
  'Date: Tue, 08 Dec 2026 10:00:00 +0000',
  ...extra,
  'MIME-Version: 1.0',
  'Content-Type: text/html; charset=utf-8',
  '',
  html,
].join('\r\n'))

const banner = (app: import('@playwright/test').Page) => app.locator('.message-view .banner')

test.describe('newsletters: Unsubscribe at the top of the mail', () => {
  test('List-Unsubscribe https: the banner names the sender and opens the link outside the app after link protection', async ({ app, mailbox, user }) => {
    await mailbox.with(async (c) => {
      await c.append('INBOX', raw(user, 'Weekly digest', [
        'List-Unsubscribe: <mailto:leave@news.example.test?subject=stop>, <https://news.example.test/u/42>',
        'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
      ], '<p>Hello</p>'), [], new Date())
      await c.append('INBOX', raw(user, 'Just a note', [], '<p>No list here, <a href="https://news.example.test/a">read more</a></p>'), [], new Date())
    })
    await app.reload()
    await openRow(app, 'Just a note')
    await expect(banner(app)).toHaveCount(0)

    await openRow(app, 'Weekly digest')
    await expect(banner(app)).toContainText('Newsletter from Weekly News')
    const button = banner(app).getByRole('button', { name: 'Unsubscribe' })
    await expect(button).toHaveAttribute('title', 'Open https://news.example.test/u/42')
    await app.context().route('https://news.example.test/**', (route) => route.fulfill({ contentType: 'text/html', body: '<p>You are unsubscribed.</p>' }))
    const popup = app.waitForEvent('popup')
    await button.click()
    const dialog = app.getByRole('dialog', { name: 'Open Link' })
    await expect(dialog).toContainText('news.example.test')
    await dialog.getByRole('button', { name: 'Open', exact: true }).click()
    const opened = await popup
    await opened.waitForLoadState()
    expect(opened.url()).toBe('https://news.example.test/u/42')
    await opened.close()
  })

  test('List-Unsubscribe mailto only: a prefilled mail to the list goes out through SMTP', async ({ app, mailbox, user }) => {
    await mailbox.with(async (c) => {
      await c.append('INBOX', raw(user, 'Mailto list', [`List-Unsubscribe: <mailto:leave@news.example.test?subject=unsubscribe%20${encodeURIComponent(user)}>`], '<p>Hi</p>'), [], new Date())
    })
    await app.reload()
    await openRow(app, 'Mailto list')
    const button = banner(app).getByRole('button', { name: 'Unsubscribe' })
    await expect(button).toHaveAttribute('title', 'Write an unsubscribe mail to leave@news.example.test')
    await button.click()
    const compose = app.locator('.modal.compose')
    await expect(compose).toBeVisible()
    await expect(compose.locator('#compose-subject')).toHaveValue(`unsubscribe ${user}`)
    await sendAndClose(app)
    await expect.poll(() => smtpLog().filter((m) => m.to.includes('leave@news.example.test') && m.raw.includes(`unsubscribe ${user}`)).length).toBe(1)
  })

  test('no header: a German "Newsletter abbestellen" link in the text is offered; in Junk only a warning', async ({ app, mailbox, user }) => {
    await mailbox.with(async (c) => {
      await c.append('INBOX', raw(user, 'Angebote der Woche', [], '<p>Tolle Angebote</p><p><a href="https://shop.example.test/abmelden?id=7">Newsletter abbestellen</a></p>'), [], new Date())
      await c.append(mbox('Junk'), raw(user, 'You won', ['List-Unsubscribe: <https://spam.example.test/confirm>'], '<p>Prize</p>'), [], new Date())
    })
    await app.reload()
    await openRow(app, 'Angebote der Woche')
    await expect(banner(app).getByRole('button', { name: 'Unsubscribe' })).toHaveAttribute('title', 'Open https://shop.example.test/abmelden?id=7')

    await app.locator('.sidebar .folder-item').filter({ hasText: /^\s*Junk/ }).click()
    await openRow(app, 'You won')
    await expect(banner(app)).toContainText('This looks like spam')
    await expect(banner(app).getByRole('button')).toHaveCount(0)
  })
})
