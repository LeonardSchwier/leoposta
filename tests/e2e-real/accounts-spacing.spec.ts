import { test, expect } from './fixtures'
import { openPreferences } from './helpers-actions'

type Card = { card: string; headToContent: number; bottom: number }

test('Accounts page: every card has the same space under its title and at its bottom; text areas have padding and their placeholder fits', async ({ app, user }) => {
  await app.route('**/api/goa/accounts', (route) => route.fulfill({ json: { available: true, accounts: [
    { goaId: 'a1', identity: 'erika@example.test', providerName: 'Example Provider', hasMail: true, hasDav: true },
    { goaId: 'a2', identity: 'max@example.test', providerName: 'Other Provider', hasMail: true, hasDav: false },
  ] } }))
  await app.reload()
  await openPreferences(app, 'Accounts')
  await expect(app.getByText('Import from GNOME Online Accounts')).toBeVisible()

  const cards = () => app.locator('.settings-modal').evaluate((root): Card[] => Array.from(root.querySelectorAll('.form-section'))
    .filter((c) => (c as HTMLElement).offsetParent)
    .map((c) => {
      const title = c.querySelector(':scope > h3') as Element
      const next = title.nextElementSibling as Element
      const last = Array.from(c.children).reverse().find((e) => e.getBoundingClientRect().height > 0) as Element
      return {
        card: (title.textContent || '').trim().slice(0, 30),
        headToContent: Math.round(next.getBoundingClientRect().top - title.getBoundingClientRect().bottom),
        bottom: Math.round(c.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom),
      }
    }))
  const same = (list: Card[], key: 'headToContent' | 'bottom') => {
    const values = list.map((c) => c[key])
    return { spread: Math.max(...values) - Math.min(...values), detail: list.map((c) => `${c.card}: ${c[key]}`) }
  }

  for (const state of ['list', 'edit'] as const) {
    if (state === 'edit') {
      await app.getByRole('button', { name: `Edit ${user}` }).click()
      await expect(app.locator('#pgp-private')).toBeAttached()
    }
    const list = await cards()
    expect(list.length).toBeGreaterThan(4)
    for (const key of ['headToContent', 'bottom'] as const) {
      const { spread, detail } = same(list, key)
      expect(spread, `${state}: ${key} differs between cards\n${detail.join('\n')}`).toBeLessThanOrEqual(1)
    }
  }

  const emptyStatus = await app.locator('.pgp-status').evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { text: (el.textContent || '').trim(), space: Math.round(r.height + parseFloat(getComputedStyle(el).marginTop)) }
  })
  expect(emptyStatus.text).toBe('')
  expect(emptyStatus.space, 'the PGP status area without a message takes no space').toBeLessThanOrEqual(1)

  const areas = await app.locator('.settings-modal').evaluate((root) => Array.from(root.querySelectorAll('textarea')).map((el) => {
    const cs = getComputedStyle(el)
    const ctx = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
    const inner = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
    return { id: el.id, paddingTop: parseFloat(cs.paddingTop), paddingLeft: parseFloat(cs.paddingLeft), placeholderWidth: ctx.measureText(el.placeholder.split('\n')[0]).width, inner }
  }))
  expect(areas.length).toBeGreaterThanOrEqual(3)
  for (const a of areas) {
    expect(a.paddingTop, `${a.id} padding-top`).toBeGreaterThanOrEqual(6)
    expect(a.paddingLeft, `${a.id} padding-left`).toBeGreaterThanOrEqual(8)
    expect(a.placeholderWidth, `${a.id} placeholder wider than the field`).toBeLessThanOrEqual(a.inner)
  }
})
