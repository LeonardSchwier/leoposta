import { test, expect, type Page } from './fixtures'
import { flagsOf, moreMenu, openRow, row, toast } from './helpers-actions'

const rgb = (page: Page, selector: string, prop = 'background-color') =>
  page.locator(selector).first().evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop)

test('GNOME skin in the browser: attributes, header bars, colours, no window controls', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [
    { subject: 'Native one', text: 'First.' },
    { subject: 'Native two', text: 'Second.' },
  ])
  await app.reload()
  const html = app.locator('html')
  await expect(html).toHaveAttribute('data-platform', 'gnome')
  await expect(html).toHaveAttribute('data-shell', 'browser')
  await expect(html).toHaveAttribute('data-theme', 'light')
  await expect(html).toHaveAttribute('data-accent', 'blue')

  const main = app.locator('header.main-headerbar')
  await expect(main).toBeVisible()
  expect(Math.round((await main.boundingBox())!.height)).toBe(46)
  await expect(app.locator('header.sidebar-headerbar')).toBeVisible()
  await expect(app.locator('header.sidebar-headerbar .title')).toBeEmpty()
  await expect(app.locator('header.sidebar-headerbar').getByRole('button', { name: 'New Message' })).toBeVisible()
  await expect(app.locator('header.sidebar-headerbar').getByRole('button', { name: 'Main Menu' })).toBeVisible()
  await expect(app.getByTestId('main-title')).toHaveText('Inbox')
  await expect(main).toContainText('2 unread')
  expect(await rgb(app, '.message-list-container')).toBe('rgb(243, 243, 245)')
  expect(await rgb(app, '.reading-headerbar')).toBe('rgb(255, 255, 255)')
  expect(await rgb(app, '.sidebar')).toBe('rgb(235, 235, 237)')

  await expect(app.locator('.window-controls')).toHaveCount(0)

  await openRow(app, 'Native one')
  await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Native one')).toContain('\\Seen')
  await expect(main).toContainText('1 unread')
})

test('GNOME skin follows the system dark style', async ({ page, account }) => {
  void account
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  await expect(page.locator('.sidebar')).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  expect(await rgb(page, '.message-list-container')).toBe('rgb(40, 40, 44)')
  expect(await rgb(page, '.reading-headerbar')).toBe('rgb(29, 29, 32)')
  expect(await rgb(page, '.sidebar')).toBe('rgb(46, 46, 50)')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  expect(await rgb(page, '.message-list-container')).toBe('rgb(243, 243, 245)')
  expect(await rgb(page, '.reading-headerbar')).toBe('rgb(255, 255, 255)')
})

test('macOS skin tokens in the browser: forced skin, light and dark colours and system font', async ({ page, account }) => {
  void account
  await page.goto('/?platform=macos')
  await expect(page.locator('.sidebar')).toBeVisible()
  const html = page.locator('html')
  await expect(html).toHaveAttribute('data-platform', 'macos')
  expect(await rgb(page, '.sidebar')).toBe('rgb(232, 232, 232)')
  expect(await rgb(page, 'body')).toBe('rgb(236, 236, 236)')
  expect(await rgb(page, 'body', 'font-size')).toBe('13px')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(html).toHaveAttribute('data-theme', 'dark')
  expect(await rgb(page, '.sidebar')).toBe('rgb(43, 43, 43)')
  expect(await rgb(page, 'body')).toBe('rgb(50, 50, 50)')
})

test('GNOME sidebar and message rows: symbolic icons, neutral selection, unread dot and star act on the server', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [
    { subject: 'Row read later', text: 'One.' },
    { subject: 'Row starred later', text: 'Two.' },
  ])
  await app.reload()
  const sidebar = app.locator('.sidebar')
  const inbox = sidebar.locator('.folder-item').filter({ has: app.locator('[data-icon="inbox"]') })
  await expect(inbox).toBeVisible()
  await expect(sidebar).not.toContainText(/\p{Extended_Pictographic}/u)
  expect(Math.round((await inbox.boundingBox())!.height)).toBe(36)
  await expect(inbox).toHaveCSS('border-radius', '9px')
  await expect(inbox.locator('.badge')).toHaveText('2')
  await expect(inbox.locator('.badge')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(sidebar.locator('.section-label').first()).toHaveCSS('text-transform', 'none')

  const read = row(app, 'Row read later')
  const starred = row(app, 'Row starred later')
  await expect(read.locator('.unread-dot')).toHaveCSS('background-color', 'rgb(53, 132, 228)')
  await expect(read.locator('.sender-name')).toHaveCSS('font-weight', '700')
  await expect(app.locator('.message-list')).not.toContainText(/\p{Extended_Pictographic}/u)

  await openRow(app, 'Row read later')
  await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Row read later')).toContain('\\Seen')
  await expect(read.locator('.unread-dot')).toHaveCount(0)
  await expect(read.locator('.sender-name')).toHaveCSS('font-weight', '400')
  await expect(read).not.toHaveCSS('box-shadow', /rgb/)
  await expect(inbox.locator('.badge')).toHaveText('1')

  const star = starred.locator('.star-btn')
  await expect(star).toHaveCSS('opacity', '0')
  await starred.hover()
  await expect(star).toHaveCSS('opacity', '1')
  await star.click()
  await expect.poll(() => flagsOf(mailbox, 'INBOX', 'Row starred later')).toContain('\\Flagged')
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  await expect(star.locator('[data-icon="starred"]')).toBeVisible()
  await app.mouse.move(1, 1)
  await expect(star).toHaveCSS('opacity', '1')
  await expect(star).toHaveCSS('color', 'rgb(245, 194, 17)')
  await expect(starred.locator('.unread-dot')).toBeVisible()

  await sidebar.getByRole('button', { name: 'New Message' }).click()
  await expect(app.getByRole('dialog', { name: 'Compose message' })).toBeVisible()
})

test('main menu: Preferences, Keyboard Shortcuts and About open from the menu and by key; mail keys stay inside the dialogs', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Stays while dialogs are open', text: 'Keep me.' }])
  await app.reload()
  const menuButton = app.locator('.sidebar-headerbar').getByRole('button', { name: 'Main Menu' })
  await expect(menuButton).toBeVisible()
  await expect(app.locator('.settings-btn')).toHaveCount(0)
  const menu = app.getByRole('menu', { name: 'Main Menu' })

  await app.locator('body').press('F10')
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem')).toHaveText([/^\s*Preferences\s*Ctrl\+,\s*$/, /^\s*Keyboard Shortcuts\s*Ctrl\+\?\s*$/, /^\s*About Leoposta\s*$/])
  await expect(menu.getByRole('menuitem').first()).toBeFocused()
  await app.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  await menuButton.click()
  await menu.getByRole('menuitem', { name: /^Preferences/ }).click()
  const prefs = app.getByRole('dialog', { name: 'Preferences' })
  await expect(prefs).toBeVisible()
  await expect(prefs.getByRole('tab', { name: 'Accounts' })).toHaveAttribute('aria-selected', 'true')
  await prefs.getByRole('tab', { name: 'Rules' }).click()
  await expect(prefs.getByRole('tab', { name: 'Rules' })).toHaveAttribute('aria-selected', 'true')
  await prefs.getByRole('button', { name: 'Close preferences' }).click()
  await expect(prefs).toHaveCount(0)
  await app.locator('body').press('Control+,')
  await expect(prefs).toBeVisible()
  await app.keyboard.press('Escape')
  await expect(prefs).toHaveCount(0)

  await openRow(app, 'Stays while dialogs are open')
  await menuButton.click()
  await menu.getByRole('menuitem', { name: /^Keyboard Shortcuts/ }).click()
  const shortcuts = app.getByRole('dialog', { name: 'Keyboard Shortcuts' })
  await expect(shortcuts.getByRole('heading', { name: 'Mail' })).toBeVisible()
  await app.keyboard.press('d')
  await app.keyboard.press('Escape')
  await expect(shortcuts).toHaveCount(0)

  await menuButton.click()
  await menu.getByRole('menuitem', { name: 'About Leoposta' }).click()
  const about = app.getByRole('dialog', { name: 'About Leoposta' })
  await expect(about.getByRole('heading', { name: 'Leoposta' })).toBeVisible()
  await expect(about.getByTestId('app-version')).toHaveText(/^\d+\.\d+\.\d+ \([0-9a-f]{7}\)$/)
  await expect(about.getByRole('link', { name: 'Website' })).toHaveAttribute('href', 'https://github.com/LeonardSchwier/leoposta')
  await app.keyboard.press('d')
  await about.getByRole('button', { name: 'Close' }).click()
  await expect(about).toHaveCount(0)

  expect(await mailbox.messages('INBOX').then((ms) => ms.map((m) => m.subject))).toContain('Stays while dialogs are open')
  await expect(row(app, 'Stays while dialogs are open')).toBeVisible()
})

test('toasts: Delete and a two-message Archive can be undone and the mail comes back on the server; Close keeps the move', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Undo alpha' }, { subject: 'Undo beta' }, { subject: 'Undo gamma' }])
  await app.reload()
  const inbox = async () => (await mailbox.messages('INBOX')).map((m) => m.subject).sort()
  const note = toast(app)

  await expect(app.locator('.no-message h2')).toHaveText('No Message Selected')
  await openRow(app, 'Undo alpha')
  await app.keyboard.press('d')
  await expect(note).toContainText('Moved to Trash')
  await mailbox.waitFor('Trash', (m) => m.some((x) => x.subject === 'Undo alpha'))
  await note.getByRole('button', { name: 'Undo' }).click()
  await expect(note).toHaveText(/^\s*Restored\s*$/)
  await expect.poll(inbox).toEqual(['Undo alpha', 'Undo beta', 'Undo gamma'])
  await mailbox.waitFor('Trash', (m) => !m.some((x) => x.subject === 'Undo alpha'))
  await expect(row(app, 'Undo alpha')).toBeVisible()

  await row(app, 'Undo beta').locator('.message-subject').click()
  await app.keyboard.press('Shift+ArrowDown')
  await expect(app.locator('.message-row.selected')).toHaveCount(2)
  const picked = (await app.locator('.message-row.selected .message-subject').allTextContents()).map((t) => t.trim()).sort()
  await app.keyboard.press('a')
  await expect(note).toContainText('(2 messages)')
  await expect.poll(inbox).toEqual(['Undo alpha', 'Undo beta', 'Undo gamma'].filter((s) => !picked.includes(s)))
  await note.getByRole('button', { name: 'Undo' }).click()
  await expect(note).toContainText('2 messages restored')
  await expect.poll(inbox).toEqual(['Undo alpha', 'Undo beta', 'Undo gamma'])

  await openRow(app, 'Undo gamma')
  await app.keyboard.press('d')
  await expect(note).toContainText('Moved to Trash')
  await note.getByRole('button', { name: 'Close notification' }).click()
  await expect(note).toHaveCount(0)
  await mailbox.waitFor('Trash', (m) => m.some((x) => x.subject === 'Undo gamma'))
  expect(await inbox()).toEqual(['Undo alpha', 'Undo beta'])
})

test('reading pane: icon-only toolbar with tooltips; More → Show Headers shows the raw headers from the server and the route, first hop first', async ({ app, mailbox, user }) => {
  const raw = Buffer.from([
    'Received: from relay.example.test (relay.example.test [192.0.2.7])',
    '\tby mx.example.test with ESMTPS id 4abc; Tue, 08 Dec 2026 10:00:01 +0000',
    'Received: from unknown (HELO spammer.invalid) (198.51.100.9)',
    '\tby relay.example.test; Tue, 08 Dec 2026 09:59:58 +0000',
    'From: Win <prize@spammer.invalid>',
    `To: ${user}`,
    'Subject: Route check',
    'Message-ID: <route-check@example.test>',
    'Date: Tue, 08 Dec 2026 10:00:01 +0000',
    'Content-Type: text/plain',
    '',
    'Claim your prize',
  ].join('\r\n'))
  await mailbox.with(async (c) => { await c.append('INBOX', raw, [], new Date()) })
  await app.reload()
  await openRow(app, 'Route check')

  const toolbar = app.getByRole('toolbar', { name: 'Message actions' })
  for (const [name, tip] of [['Reply', 'Reply (r)'], ['Reply all', 'Reply all'], ['Forward', 'Forward'], ['Archive', 'Archive (a)'], ['Mark as junk', 'Mark as junk'], ['Delete', 'Delete (d)'], ['Star', 'Star (s)'], ['More', 'More']]) {
    const b = toolbar.getByRole('button', { name, exact: true })
    await expect(b).toBeVisible()
    await expect(b).toHaveText('')
    await expect(b).toHaveAttribute('title', tip)
    await expect(b.locator('[data-icon]')).toHaveCount(1)
  }
  await expect(app.locator('.message-view .view-header')).not.toContainText(/\p{Extended_Pictographic}/u)

  await moreMenu(app, /^Show Headers/)
  const dlg = app.getByRole('dialog', { name: 'Message Headers' })
  const shown = dlg.getByTestId('raw-headers')
  await expect(shown).toContainText('Received: from unknown (HELO spammer.invalid) (198.51.100.9)')
  await expect(shown).toContainText('Message-ID: <route-check@example.test>')
  await expect(shown).not.toContainText('Claim your prize')
  const onServer = await mailbox.with(async (c) => {
    const lock = await c.getMailboxLock('INBOX')
    try {
      const uid = (await c.search({ header: { 'message-id': '<route-check@example.test>' } }, { uid: true }) || [])[0]
      return (await c.fetchOne(String(uid), { headers: true }, { uid: true }))?.headers?.toString('utf-8') ?? ''
    } finally { lock.release() }
  })
  await expect.poll(async () => (await shown.textContent())?.trim()).toBe(onServer.trim())

  const hops = dlg.getByTestId('received-chain').locator('li')
  await expect(hops).toHaveCount(2)
  await expect(hops.first()).toContainText('unknown (HELO spammer.invalid)')
  await expect(hops.first()).toContainText('198.51.100.9')
  await expect(hops.first()).toContainText('→ relay.example.test')
  await expect(hops.last()).toContainText('→ mx.example.test')
  await dlg.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dlg).toHaveCount(0)
})
