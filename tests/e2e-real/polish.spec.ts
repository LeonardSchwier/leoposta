import { test, expect, type Page } from './fixtures'
import { openRow, row, subjects, toast, openPreferences } from './helpers-actions'

type DragImageRecord = { cls: string; text: string; badge: string | null; w: number; h: number; connected: boolean }
type Probe = { __dragImages: DragImageRecord[] }

async function recordDragImages(app: Page) {
  await app.addInitScript(() => {
    const w = window as unknown as Probe
    w.__dragImages = []
    const orig = DataTransfer.prototype.setDragImage
    DataTransfer.prototype.setDragImage = function (el: Element, x: number, y: number) {
      const r = el.getBoundingClientRect()
      w.__dragImages.push({
        cls: el.className,
        text: el.textContent ?? '',
        badge: el.querySelector('.lp-drag-image__badge')?.textContent ?? null,
        w: r.width,
        h: r.height,
        connected: el.isConnected
      })
      return orig.call(this, el, x, y)
    }
  })
  await app.reload()
  await expect(app.locator('.sidebar')).toBeVisible()
}

const dragImages = (app: Page) => app.evaluate(() => (window as unknown as Probe).__dragImages)

function sidebarMailbox(app: Page, label: string) {
  return app.locator('.sidebar .folder-item').filter({ has: app.locator('.folder-name', { hasText: new RegExp(`^${label}$`) }) })
}

test.describe('drag & drop', () => {
  test('a row dragged onto Archive uses a small crisp chip as drag image and moves on the server', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'Drag me to the archive' }, { subject: 'Stay here' }])
    await recordDragImages(app)

    await row(app, 'Drag me to the archive').dragTo(sidebarMailbox(app, 'Archive'))

    const imgs = await dragImages(app)
    expect(imgs).toHaveLength(1)
    expect(imgs[0].cls).toContain('lp-drag-image')
    expect(imgs[0].connected).toBe(true)
    expect(imgs[0].text).toContain('Drag me to the archive')
    expect(imgs[0].badge).toBeNull()
    const rowBox = await app.locator('.message-row').first().boundingBox()
    expect(imgs[0].w).toBeLessThan(320)
    expect(imgs[0].h).toBeLessThan(48)
    expect(imgs[0].h).toBeLessThan(rowBox!.height)

    await mailbox.waitFor('Archive', (m) => m.some((x) => x.subject === 'Drag me to the archive'))
    expect(await subjects(mailbox, 'INBOX')).toEqual(['Stay here'])
    await expect(row(app, 'Drag me to the archive')).toHaveCount(0)
    await expect(app.locator('.lp-drag-image')).toHaveCount(0)
    await expect(app.locator('.message-row.dragging')).toHaveCount(0)
    await expect(app.locator('.folder-item.drop-target, .folder-row.drop-target')).toHaveCount(0)
    await expect(toast(app)).toBeVisible()
  })

  test('a multi-selection drags as a stack with a count badge and all of it moves', async ({ mailbox, app }) => {
    await mailbox.createFolder('Clients')
    await mailbox.seed('INBOX', [{ subject: 'First of two' }, { subject: 'Second of two' }, { subject: 'Not selected' }])
    await recordDragImages(app)

    const first = app.locator('.message-row').first()
    await first.click()
    await app.keyboard.press('Shift+ArrowDown')
    await expect(app.locator('.message-row.selected')).toHaveCount(2)
    const picked = await app.locator('.message-row.selected .message-subject').allTextContents()

    await app.locator('.message-row.selected').first().dragTo(
      app.locator('.sidebar .folder-row').filter({ has: app.locator('.folder-name', { hasText: /^Clients$/ }) })
    )

    const imgs = await dragImages(app)
    expect(imgs).toHaveLength(1)
    expect(imgs[0].cls).toContain('lp-drag-image--stack')
    expect(imgs[0].badge).toBe('2')

    const moved = picked.map((s) => s.trim())
    expect(moved).toHaveLength(2)
    const all = ['First of two', 'Second of two', 'Not selected']
    await mailbox.waitFor('Clients', (m) => moved.every((s) => m.some((x) => x.subject === s)))
    await mailbox.waitFor('INBOX', (m) => m.length === 1)
    expect(await subjects(mailbox, 'INBOX')).toEqual(all.filter((s) => !moved.includes(s)))
    await expect(app.locator('.lp-drag-image')).toHaveCount(0)
  })
})

function animationOf(app: Page, selector: string) {
  return app.locator(selector).first().evaluate((el) => {
    const cs = getComputedStyle(el)
    return { name: cs.animationName, duration: parseFloat(cs.animationDuration) * (cs.animationDuration.endsWith('ms') ? 1 : 1000) }
  })
}

test.describe('motion', () => {
  test('dialogs and menus pop in quickly, close at once, and keyboard navigation is never animated', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'One' }, { subject: 'Two' }, { subject: 'Three' }])
    await app.reload()
    await expect(row(app, 'Three')).toBeVisible()

    await app.keyboard.press('Control+k')
    const palette = app.getByRole('dialog', { name: 'Command palette' })
    await expect(palette).toBeVisible()
    const pop = await animationOf(app, '.palette')
    expect(pop.name).toBe('lp-pop-in')
    expect(pop.duration).toBeGreaterThan(0)
    expect(pop.duration).toBeLessThanOrEqual(200)
    expect((await animationOf(app, '.palette-backdrop')).name).toBe('fade-in')
    await app.keyboard.type('sett')
    await expect(palette.getByRole('combobox')).toHaveValue('sett')
    await app.keyboard.press('Escape')
    await expect(palette).toHaveCount(0)

    await row(app, 'Two').click({ button: 'right' })
    const menu = app.getByRole('menu')
    await expect(menu).toBeVisible()
    const m = await animationOf(app, '.context-menu')
    expect(m.name).toBe('lp-menu-in')
    expect(m.duration).toBeLessThanOrEqual(150)
    await app.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)

    await openRow(app, 'One')
    await app.keyboard.press('j')
    const selected = app.locator('.message-row.selected')
    await expect(selected).toHaveCount(1)
    expect(await selected.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s')
  })

  test('prefers-reduced-motion turns entrance animations off', async ({ mailbox, app }) => {
    await mailbox.seed('INBOX', [{ subject: 'Calm' }])
    await app.emulateMedia({ reducedMotion: 'reduce' })
    await app.reload()
    await expect(row(app, 'Calm')).toBeVisible()

    await app.keyboard.press('Control+k')
    await expect(app.getByRole('dialog', { name: 'Command palette' })).toBeVisible()
    expect((await animationOf(app, '.palette')).duration).toBeLessThanOrEqual(1)
    await app.keyboard.press('Escape')

    await row(app, 'Calm').click({ button: 'right' })
    await expect(app.getByRole('menu')).toBeVisible()
    expect((await animationOf(app, '.context-menu')).duration).toBeLessThanOrEqual(1)
    await app.keyboard.press('Escape')

    await openPreferences(app)
    await expect(app.getByRole('dialog', { name: 'Preferences' })).toBeVisible()
    expect((await animationOf(app, '.settings-modal')).duration).toBeLessThanOrEqual(1)
  })
})
