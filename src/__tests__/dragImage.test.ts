// @vitest-environment jsdom
// The drag preview for message rows: a small, crisp chip (vector envelope +
// subject + count badge) instead of the browser's default snapshot of the
// whole 76px row, which WebKitGTK scales up and blurs.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { dragImageLabel, buildDragImage, attachMessageDragImage, dragImageScale, DRAG_IMAGE_CLASS } from '../lib/dragImage'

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
    // Text, never HTML: a subject is untrusted input.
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

describe('dragImageScale', () => {
  const WEBKITGTK = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
  const CHROMIUM = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
  const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
  const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'
  const ANDROID = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36'

  // WebKitGTK (the desktop app) renders the drag image at the device pixel
  // ratio but GTK shows that bitmap without its scale: at 2× it came out
  // twice as large. Shrink the chip by 1/dpr there so it shows at its size.
  it('compensates WebKitGTK on HiDPI screens', () => {
    expect(dragImageScale(WEBKITGTK, 2)).toBe(0.5)
    expect(dragImageScale(WEBKITGTK, 1.5)).toBeCloseTo(1 / 1.5)
  })
  it('leaves WebKitGTK at 1× alone', () => {
    expect(dragImageScale(WEBKITGTK, 1)).toBe(1)
  })
  it('leaves engines that scale drag images correctly alone', () => {
    for (const ua of [CHROMIUM, SAFARI, FIREFOX, ANDROID]) expect(dragImageScale(ua, 2), ua).toBe(1)
  })
  it('ignores nonsense ratios', () => {
    expect(dragImageScale(WEBKITGTK, 0)).toBe(1)
    expect(dragImageScale(WEBKITGTK, Number.NaN)).toBe(1)
    expect(dragImageScale(WEBKITGTK, 0.5)).toBe(1)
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

  it('applies a compensating scale to the chip and to the pointer offset', () => {
    const plain = fakeTransfer()
    attachMessageDragImage(plain, document, { subject: 'A', count: 1 })
    const [, x1, y1] = plain.setDragImage.mock.calls[0]
    const scaled = fakeTransfer()
    attachMessageDragImage(scaled, document, { subject: 'A', count: 1, scale: 0.5 })
    const [el, x2, y2] = scaled.setDragImage.mock.calls[0]
    expect((el as HTMLElement).style.zoom).toBe('0.5')
    expect(x2).toBeCloseTo(x1 * 0.5)
    expect(y2).toBeCloseTo(y1 * 0.5)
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
    // Nothing left behind when the browser refused the image.
    expect(document.querySelector('.' + DRAG_IMAGE_CLASS)).toBeNull()
    expect(() => cleanup()).not.toThrow()
  })
})
