import { describe, it, expect } from 'vitest'
import { prefersReducedMotion, exitDuration, MOTION } from '../lib/motion'

const mq = (matches: boolean) => (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' && matches })

describe('prefersReducedMotion', () => {
  it('is true when the media query matches', () => {
    expect(prefersReducedMotion(mq(true))).toBe(true)
  })
  it('is false when it does not', () => {
    expect(prefersReducedMotion(mq(false))).toBe(false)
  })
  it('is false when matchMedia is unavailable (SSR, old engines)', () => {
    expect(prefersReducedMotion(undefined)).toBe(false)
  })
  it('is false when matchMedia throws', () => {
    expect(prefersReducedMotion(() => { throw new Error('x') })).toBe(false)
  })
})

describe('exitDuration', () => {
  it('is 0 under reduced motion: things leave at once', () => {
    expect(exitDuration(MOTION.exit, mq(true))).toBe(0)
  })
  it('is the given duration otherwise', () => {
    expect(exitDuration(MOTION.exit, mq(false))).toBe(MOTION.exit)
  })
})

describe('MOTION tokens', () => {
  it('stay in the fast range so nothing feels slow', () => {
    for (const [name, ms] of Object.entries(MOTION)) {
      expect(ms, name).toBeGreaterThan(0)
      expect(ms, name).toBeLessThanOrEqual(220)
    }
  })
  it('leaving is faster than entering', () => {
    expect(MOTION.exit).toBeLessThan(MOTION.dialog)
  })
})
