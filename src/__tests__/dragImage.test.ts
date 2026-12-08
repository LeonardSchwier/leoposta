import { describe, it, expect, afterEach, vi } from 'vitest'
import { dragImageLabel, buildDragImage, attachMessageDragImage, dragImageMode, DRAG_IMAGE_CLASS } from '../lib/dragImage'

afterEach(() => { document.body.innerHTML = '' })

describe('dragImageLabel', () => {
  it('uses the subject and no badge for one message', () => {
    expect(dragImageLabel('Quarterly report', 1)).toEqual({ title: 'Quarterly report', badge: null })
  })

  it('adds a count badge for a multi-selection', () => {
    expect(dragImageLabel('Quarterly report', 3)).toEqual({ title: 'Quarterly report', badge: '3' })
  })

  it('falls back to (no subject) for empty or blank subjects', () => {
    expect(dragImageLabel('', 1).title).toBe('(no subject)')
    expect(dragImageLabel('   ', 1).title).toBe('(no subject)')
    expect(dragImageLabel(undefined, 1).title).toBe('(no subject)')
  })

  it('collapses whitespace and truncates long subjects with an ellipsis', () => {
    const long = 'Re:  ' + 'a'.repeat(200)
    const { title } = dragImageLabel(long, 1)
    expect(title.length).toBeLessThanOrEqual(60)
    expect(title.endsWith('…')).toBe(true)
    expect(title.startsWith('Re: a')).toBe(true)
  })

  it('caps the badge at 999+', () => {
    expect(dragImageLabel('x', 1500).badge).toBe('999+')
  })

  it('treats a count below 1 as one message', () => {
    expect(dragImageLabel('x', 0).badge).toBeNull()
  })
})

describe('buildDragImage', () => {
  it('builds a small chip with a vector icon, the subject as text, and the badge', () => {
    const el = buildDragImage(document, { subject: 'Hello <b>there</b>', count: 2 })
    expect(el.classList.contains(DRAG_IMAGE_CLASS)).toBe(true)
    expect(el.querySelector('svg')).not.toBeNull()
    expect(el.querySelector('.lp-drag-image__title')?.textContent).toBe('Hello <b>there</b>')
    expect(el.querySelector('b')).toBeNull()
    expect(el.querySelector('.lp-drag-image__badge')?.textContent).toBe('2')
    expect(el.getAttribute('aria-hidden')).toBe('true')
  })

  it('has no badge for a single message', () => {
    const el = buildDragImage(document, { subject: 'One', count: 1 })
    expect(el.querySelector('.lp-drag-image__badge')).toBeNull()
    expect(el.classList.contains('lp-drag-image--stack')).toBe(false)
  })

  it('marks a multi-selection as a stack', () => {
    const el = buildDragImage(document, { subject: 'Many', count: 4 })
    expect(el.classList.contains('lp-drag-image--stack')).toBe(true)
  })
})

describe('dragImageMode', () => {
  const WEBKITGTK = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
  const CHROMIUM = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
  const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
  const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'
  const ANDROID = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36'

  it('draws the chip in the page on WebKitGTK HiDPI, where the native drag image is a 1x bitmap blown up', () => {
    expect(dragImageMode(WEBKITGTK, 2)).toBe('ghost')
    expect(dragImageMode(WEBKITGTK, 1.5)).toBe('ghost')
  })
  it('keeps the native drag image where it is sharp', () => {
    expect(dragImageMode(WEBKITGTK, 1)).toBe('native')
    for (const ua of [CHROMIUM, SAFARI, FIREFOX, ANDROID]) expect(dragImageMode(ua, 2), ua).toBe('native')
  })
  it('ignores nonsense ratios', () => {
    expect(dragImageMode(WEBKITGTK, 0)).toBe('native')
    expect(dragImageMode(WEBKITGTK, Number.NaN)).toBe('native')
  })
})

describe('attachMessageDragImage', () => {
  function fakeTransfer() {
    return { setDragImage: vi.fn() }
  }

  it('mounts the chip in the document and hands it to setDragImage near the pointer', () => {
    const dt = fakeTransfer()
    const cleanup = attachMessageDragImage(dt, document, { subject: 'Invoice', count: 1 })
    const el = document.querySelector('.' + DRAG_IMAGE_CLASS)
    expect(el).not.toBeNull()
    expect(dt.setDragImage).toHaveBeenCalledTimes(1)
    const [img, x, y] = dt.setDragImage.mock.calls[0]
    expect(img).toBe(el)
    expect(x).toBeGreaterThanOrEqual(0)
    expect(y).toBeGreaterThanOrEqual(0)
    cleanup()
    expect(document.querySelector('.' + DRAG_IMAGE_CLASS)).toBeNull()
  })

  it('never shrinks or zooms the native chip (that rasterised the text at half resolution)', () => {
    const dt = fakeTransfer()
    attachMessageDragImage(dt, document, { subject: 'A', count: 1 })
    expect((dt.setDragImage.mock.calls[0][0] as HTMLElement).style.zoom).toBe('')
  })

  it('keeps only one chip: a new drag removes a stale one', () => {
    attachMessageDragImage(fakeTransfer(), document, { subject: 'A', count: 1 })
    attachMessageDragImage(fakeTransfer(), document, { subject: 'B', count: 1 })
    const all = document.querySelectorAll('.' + DRAG_IMAGE_CLASS)
    expect(all.length).toBe(1)
    expect(all[0].textContent).toContain('B')
  })

  it('cleanup is idempotent', () => {
    const cleanup = attachMessageDragImage(fakeTransfer(), document, { subject: 'A', count: 1 })
    cleanup()
    expect(() => cleanup()).not.toThrow()
  })

  it('falls back to the default image when setDragImage is missing or throws', () => {
    expect(() => attachMessageDragImage(null, document, { subject: 'A', count: 1 })()).not.toThrow()
    expect(() => attachMessageDragImage(undefined, document, { subject: 'A', count: 1 })()).not.toThrow()
    expect(document.querySelector('.' + DRAG_IMAGE_CLASS)).toBeNull()
    const throwing = { setDragImage: vi.fn(() => { throw new Error('nope') }) }
    const cleanup = attachMessageDragImage(throwing, document, { subject: 'A', count: 1 })
    expect(document.querySelector('.' + DRAG_IMAGE_CLASS)).toBeNull()
    expect(() => cleanup()).not.toThrow()
  })
})

describe('attachMessageDragImage in ghost mode', () => {
  const over = (type: string, x: number, y: number, related: EventTarget | null = document.body) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, relatedTarget: related })
    document.body.dispatchEvent(e)
  }
  const ghost = () => document.querySelector<HTMLElement>('.lp-drag-image--ghost')

  it('gives the system an empty image and shows the chip in the page at the pointer', () => {
    const dt = { setDragImage: vi.fn() }
    const cleanup = attachMessageDragImage(dt, document, { subject: 'Invoice', count: 2, mode: 'ghost', at: { x: 50, y: 60 } })
    const [placeholder, px, py] = dt.setDragImage.mock.calls[0]
    expect(placeholder).toBeInstanceOf(HTMLImageElement)
    expect((placeholder as HTMLImageElement).src).toMatch(/^data:image\/gif;base64,/)
    expect((placeholder as HTMLImageElement).isConnected).toBe(false)
    expect([px, py]).toEqual([0, 0])
    const g = ghost()!
    expect(g.classList.contains(DRAG_IMAGE_CLASS)).toBe(true)
    expect(g.textContent).toContain('Invoice')
    expect(g.querySelector('.lp-drag-image__badge')?.textContent).toBe('2')
    expect(g.style.transform).toBe('translate3d(60px, 70px, 0px)')
    expect(g.hidden).toBe(false)
    cleanup()
    expect(ghost()).toBeNull()
    expect(document.body.children.length).toBe(0)
  })

  it('follows dragover, hides when the pointer leaves the window and comes back with it', () => {
    const cleanup = attachMessageDragImage({ setDragImage: vi.fn() }, document, { subject: 'A', count: 1, mode: 'ghost', at: { x: 0, y: 0 } })
    over('dragover', 200, 120)
    expect(ghost()!.style.transform).toBe('translate3d(210px, 130px, 0px)')
    over('dragleave', 0, 0, null)
    expect(ghost()!.hidden).toBe(true)
    over('dragover', 0, 0)
    expect(ghost()!.style.transform).toBe('translate3d(210px, 130px, 0px)')
    over('dragenter', 300, 40)
    over('dragover', 300, 40)
    expect(ghost()!.hidden).toBe(false)
    expect(ghost()!.style.transform).toBe('translate3d(310px, 50px, 0px)')
    cleanup()
    over('dragover', 10, 10)
    expect(ghost()).toBeNull()
  })

  it('without setDragImage there is no ghost either', () => {
    attachMessageDragImage(null, document, { subject: 'A', count: 1, mode: 'ghost', at: { x: 0, y: 0 } })
    expect(ghost()).toBeNull()
  })
})

