import { test, expect } from './fixtures'
import { openPreferences } from './helpers-actions'

type Look = Record<string, string>

test('Preferences: every field, label, checkbox, hint and section heading of the account view looks the same as its kind', async ({ app, user }) => {
  await app.route('**/api/pgp/gnupg', (route) => route.request().method() === 'GET'
    ? route.fulfill({ json: { available: true, enabled: true, keys: [{ fingerprint: 'AAAABBBBCCCCDDDD', userIds: ['Erika Muster <erika@example.test>'] }] } })
    : route.fulfill({ json: { success: true } }))
  await app.reload()
  await openPreferences(app, 'Accounts')
  await app.getByRole('button', { name: `Edit ${user}` }).click()
  await expect(app.locator('#acct-email')).toBeVisible()
  await expect(app.getByTestId('pgp-gnupg')).toBeVisible()

  const collect = () => app.locator('.settings-modal').evaluate((root) => {
    const pick = (el: Element, props: string[]): Look => { const c = getComputedStyle(el); return Object.fromEntries(props.map((p) => [p, c.getPropertyValue(p)])) }
    const visible = (el: Element) => (el as HTMLElement).offsetParent !== null
    const all = (sel: string) => Array.from(root.querySelectorAll(sel)).filter(visible)
    const name = (el: Element) => (el.id || el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 40)
    const fields = all('input[type=text],input[type=email],input[type=number],input[type=password],input[type=url],select,textarea')
      .map((el) => ({ name: name(el), area: el.tagName === 'TEXTAREA', look: pick(el, ['border-top-left-radius', 'border-top-width', 'border-top-color', 'font-size', 'padding-left', 'padding-top', 'background-color', 'color']) }))
    const labels = all('.form-group > label:not(.x), .form-section label[for], label[for]').filter((l) => !l.querySelector('input'))
      .map((el) => ({ name: name(el), look: pick(el, ['font-size', 'font-weight', 'color', 'margin-bottom']) }))
    const checks = all('input[type=checkbox]').filter((el) => !el.closest('.rules, .rule'))
      .map((el) => ({ name: name(el), look: pick(el, ['width', 'height', 'accent-color']), label: pick(el.closest('label') as Element, ['font-size', 'color', 'display', 'gap']) }))
    const hints = all('.hint').map((el) => ({ name: name(el), look: pick(el, ['font-size', 'color', 'line-height']) }))
    const headings = all('h3').map((el) => ({ name: name(el), look: pick(el, ['font-size', 'font-weight', 'color']), above: pick((el.closest('.form-section') ?? el.parentElement) as Element, ['border-top-width', 'padding-top']) }))
    const cards = all('.form-section').map((el) => ({ name: name(el.querySelector('h3') ?? el), look: pick(el, ['border-top-left-radius', 'border-top-width', 'border-top-color', 'padding-left', 'padding-top', 'background-color', 'margin-bottom']) }))
    const tailwind = Array.from(root.querySelectorAll('[class]')).filter((el) => /(^|\s)(text-(xs|sm|neutral)|rounded-lg|border-neutral|uppercase|tracking-wide|dark:)/.test(el.getAttribute('class') ?? '')).map(name)
    return { fields, labels, checks, hints, headings, cards, tailwind }
  })
  const pages = []
  pages.push(await collect())
  for (const page of ['General', 'Privacy & Safety'] as const) {
    await app.getByRole('tab', { name: page, exact: true }).click()
    await expect(app.getByRole('tab', { name: page, exact: true })).toHaveAttribute('aria-selected', 'true')
    pages.push(await collect())
  }
  const looks = {
    fields: pages.flatMap((p) => p.fields), labels: pages.flatMap((p) => p.labels), checks: pages.flatMap((p) => p.checks),
    hints: pages.flatMap((p) => p.hints), headings: pages.flatMap((p) => p.headings), cards: pages.flatMap((p) => p.cards), tailwind: pages.flatMap((p) => p.tailwind),
  }

  const same = (kind: string, items: { name: string, look: Look }[]) => {
    expect(items.length, `${kind} found`).toBeGreaterThan(1)
    const first = JSON.stringify(items[0].look)
    for (const it of items) expect(JSON.stringify(it.look), `${kind} "${it.name}" differs from "${items[0].name}"`).toBe(first)
  }
  const withoutTopPadding = (look: Look) => Object.fromEntries(Object.entries(look).filter(([k]) => k !== 'padding-top'))
  same('field', looks.fields.map((f) => ({ name: f.name, look: withoutTopPadding(f.look) })))
  same('single-line field top padding', looks.fields.filter((f) => !f.area).map((f) => ({ name: f.name, look: { 'padding-top': f.look['padding-top'] } })))
  same('text area top padding', looks.fields.filter((f) => f.area).map((f) => ({ name: f.name, look: { 'padding-top': f.look['padding-top'] } })))
  same('label', looks.labels)
  same('checkbox', looks.checks)
  same('checkbox label', looks.checks.map((c) => ({ name: c.name, look: c.label })))
  same('hint', looks.hints)
  same('heading', looks.headings)
  same('heading section edge', looks.headings.map((h) => ({ name: h.name, look: h.above })))
  same('card', looks.cards)
  expect(looks.tailwind, 'elements styled with leftover utility classes').toEqual([])

  await app.getByRole('tab', { name: 'Rules', exact: true }).click()
  await app.getByRole('button', { name: '+ Add rule' }).click()
  const rule = await app.locator('.rule-toggle').last().evaluate((label) => {
    const box = label.querySelector('input') as HTMLInputElement
    const c = getComputedStyle(box)
    const l = getComputedStyle(label)
    return { width: c.width, height: c.height, accent: c.accentColor, fontSize: l.fontSize, color: l.color, gap: l.gap }
  })
  const account = looks.checks[0]
  expect({ width: rule.width, height: rule.height, accent: rule.accent }).toEqual({ width: account.look.width, height: account.look.height, accent: account.look['accent-color'] })
  expect({ fontSize: rule.fontSize, color: rule.color, gap: rule.gap }).toEqual({ fontSize: account.label['font-size'], color: account.label.color, gap: account.label.gap })
})

test('Preferences has a sidebar with one tab per page; each page shows only its own cards', async ({ app }) => {
  await openPreferences(app)
  const dialog = app.getByRole('dialog', { name: 'Preferences' })
  const tabs = dialog.getByRole('tablist', { name: 'Preferences pages' }).getByRole('tab')
  await expect(tabs).toHaveText(['General', 'Accounts', 'Privacy & Safety', 'Offline', 'Rules', 'Account Health'])
  await expect(dialog.getByRole('tab', { name: 'Accounts', exact: true })).toHaveAttribute('aria-selected', 'true')
  const cards = async () => (await dialog.locator('.modal-body h3').allTextContents()).map((t) => t.trim())

  await expect.poll(cards).toContain('Your accounts')
  await expect(dialog.getByRole('heading', { name: 'Accounts', level: 2 })).toBeVisible()
  await dialog.getByRole('tab', { name: 'General', exact: true }).click()
  await expect.poll(cards).toEqual(expect.arrayContaining(['Date & Time', 'Writing', 'Sending', 'Inbox sync']))
  await expect.poll(cards).not.toContain('Your accounts')
  await dialog.getByRole('tab', { name: 'Privacy & Safety', exact: true }).click()
  await expect.poll(cards).toEqual(['Reading mail'])
  await expect(dialog.getByRole('tabpanel')).toBeVisible()
  await dialog.getByRole('tab', { name: 'Rules', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '+ Add rule' })).toBeVisible()
  await app.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('every settings page has exactly one way to close it: the X; Escape works too', async ({ app }) => {
  await openPreferences(app)
  const dialog = app.getByRole('dialog', { name: 'Preferences' })
  for (const name of ['General', 'Accounts', 'Privacy & Safety', 'Offline', 'Rules', 'Account Health']) {
    await dialog.getByRole('tab', { name, exact: true }).click()
    await expect(dialog.getByRole('button', { name: 'Close preferences' })).toHaveCount(1)
    await expect(dialog.getByRole('button', { name: /^(Close|Done)$/ })).toHaveCount(0)
  }
  await dialog.getByRole('button', { name: 'Close preferences' }).click()
  await expect(dialog).toHaveCount(0)
})
