import { describe, it, expect } from 'vitest'
import { cleanBody } from '../lib/composePaste'

describe('cleanBody and text size', () => {
  it('keeps the sizes of the formatting bar and drops any other', () => {
    expect(cleanBody('<span style="font-size: large">a</span><span style="font-size: x-large">b</span>')).toContain('font-size: x-large')
    for (const size of ['72px', '900%', 'xx-large', 'var(--x)']) expect(cleanBody(`<span style="font-size: ${size}">a</span>`)).toBe('<span>a</span>')
  })
})
