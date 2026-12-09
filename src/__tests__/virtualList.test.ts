import { describe, it, expect } from 'vitest'
import { computeVirtualRange, DEFAULT_ITEM_HEIGHT, OVERSCAN } from '../lib/virtualList'

describe('computeVirtualRange', () => {
  it('renders the first N items at scrollTop 0', () => {
    const r = computeVirtualRange({ totalItems: 100, viewportHeight: 400, scrollTop: 0 })
    expect(r.startIndex).toBe(0)
    const rendered = r.endIndex - r.startIndex + 1
    expect(rendered).toBeGreaterThan(400 / DEFAULT_ITEM_HEIGHT)
    expect(rendered - (400 / DEFAULT_ITEM_HEIGHT)).toBeLessThanOrEqual(OVERSCAN * 2 + 1)
    expect(r.paddingTop).toBe(0)
  })

  it('advances startIndex as scrollTop grows', () => {
    const a = computeVirtualRange({ totalItems: 1000, viewportHeight: 400, scrollTop: 0 })
    const b = computeVirtualRange({ totalItems: 1000, viewportHeight: 400, scrollTop: 400 })
    expect(b.startIndex).toBeGreaterThan(a.startIndex)
    expect(b.paddingTop).toBeGreaterThan(a.paddingTop)
  })

  it('clamps to totalItems at the bottom', () => {
    const r = computeVirtualRange({ totalItems: 10, viewportHeight: 400, scrollTop: 1000 })
    expect(r.endIndex).toBe(10)
    expect(r.startIndex).toBeGreaterThanOrEqual(0)
  })

  it('still renders the last rows when scrollTop is past the end of the list', () => {
    const r = computeVirtualRange({ totalItems: 10, viewportHeight: 400, scrollTop: 1000 })
    expect(r.endIndex).toBe(10)
    expect(r.startIndex).toBeLessThan(r.endIndex)
    const long = computeVirtualRange({ totalItems: 1000, viewportHeight: 400, scrollTop: 10_000_000 })
    expect(long.endIndex).toBe(1000)
    expect(long.endIndex - long.startIndex).toBeGreaterThanOrEqual(Math.ceil(400 / DEFAULT_ITEM_HEIGHT))
    expect(long.paddingBottom).toBe(0)
    expect(long.paddingTop).toBe(long.startIndex * DEFAULT_ITEM_HEIGHT)
  })

  it('treats a negative (rubber-band) or non-finite scrollTop as the top', () => {
    const top = computeVirtualRange({ totalItems: 100, viewportHeight: 400, scrollTop: 0 })
    expect(computeVirtualRange({ totalItems: 100, viewportHeight: 400, scrollTop: -80 })).toEqual(top)
    expect(computeVirtualRange({ totalItems: 100, viewportHeight: 400, scrollTop: NaN })).toEqual(top)
  })

  it('handles zero totalItems without producing negative indices', () => {
    const r = computeVirtualRange({ totalItems: 0, viewportHeight: 400, scrollTop: 0 })
    expect(r.startIndex).toBe(0)
    expect(r.endIndex).toBe(0)
    expect(r.paddingTop).toBe(0)
    expect(r.paddingBottom).toBe(0)
  })

  it('is pure: same input, same output', () => {
    const a = computeVirtualRange({ totalItems: 50, viewportHeight: 300, scrollTop: 100 })
    const b = computeVirtualRange({ totalItems: 50, viewportHeight: 300, scrollTop: 100 })
    expect(a).toEqual(b)
  })

  it('honors a caller-provided itemHeight instead of the default', () => {
    const r = computeVirtualRange({ totalItems: 100, viewportHeight: 400, scrollTop: 320, itemHeight: 80 })
    expect(r.paddingTop).toBe(0)
    const r2 = computeVirtualRange({ totalItems: 100, viewportHeight: 400, scrollTop: 800, itemHeight: 80 })
    expect(r2.paddingTop).toBe(r2.startIndex * 80)
  })

  it('paddingTop equals startIndex * itemHeight so rendering stays in position', () => {
    const r = computeVirtualRange({ totalItems: 100, viewportHeight: 400, scrollTop: 1000 })
    expect(r.paddingTop).toBe(r.startIndex * DEFAULT_ITEM_HEIGHT)
  })

  it('rendered slice covers the currently-visible viewport', () => {
    const H = 80
    const r = computeVirtualRange({ totalItems: 500, viewportHeight: 600, scrollTop: 25 * H, itemHeight: H })
    const visibleFirst = 25
    const visibleLast = 25 + Math.ceil(600 / H)
    expect(r.startIndex).toBeLessThanOrEqual(visibleFirst)
    expect(r.endIndex).toBeGreaterThanOrEqual(Math.min(visibleLast, 500))
  })
})

import { scrollToReveal } from '../lib/virtualList'

describe('scrollToReveal', () => {
  const base = { itemHeight: 80, viewportHeight: 400, totalItems: 100 }
  it('leaves the scroll position alone while the row is fully visible', () => {
    expect(scrollToReveal({ ...base, index: 0, scrollTop: 0 })).toBeNull()
    expect(scrollToReveal({ ...base, index: 4, scrollTop: 0 })).toBeNull()
    expect(scrollToReveal({ ...base, index: 10, scrollTop: 800 })).toBeNull()
  })
  it('scrolls down just far enough that the row ends at the bottom edge', () => {
    expect(scrollToReveal({ ...base, index: 5, scrollTop: 0 })).toBe(80)
    expect(scrollToReveal({ ...base, index: 20, scrollTop: 0 })).toBe(20 * 80 + 80 - 400)
  })
  it('scrolls up so the row starts at the top edge, also for a row cut off at the top', () => {
    expect(scrollToReveal({ ...base, index: 3, scrollTop: 800 })).toBe(240)
    expect(scrollToReveal({ ...base, index: 10, scrollTop: 850 })).toBe(800)
  })
  it('a row cut off at the bottom is brought fully into view', () => {
    expect(scrollToReveal({ ...base, index: 5, scrollTop: 40 })).toBe(80)
  })
  it('ignores a row that does not exist and a viewport without height', () => {
    expect(scrollToReveal({ ...base, index: -1, scrollTop: 0 })).toBeNull()
    expect(scrollToReveal({ ...base, index: 100, scrollTop: 0 })).toBeNull()
    expect(scrollToReveal({ ...base, viewportHeight: 0, index: 5, scrollTop: 0 })).toBeNull()
  })
})
