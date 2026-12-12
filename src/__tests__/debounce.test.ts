import { describe, it, expect, vi, afterEach } from 'vitest'
import { createDebouncer } from '../lib/debounce'

afterEach(() => vi.useRealTimers())

describe('createDebouncer', () => {
  it('runs only the last call after the delay', () => {
    vi.useFakeTimers()
    const d = createDebouncer(100)
    const a = vi.fn()
    const b = vi.fn()
    d.run(a)
    vi.advanceTimersByTime(60)
    d.run(b)
    vi.advanceTimersByTime(99)
    expect(b).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(a).not.toHaveBeenCalled()
    expect(b).toHaveBeenCalledTimes(1)
  })

  it('cancel drops the pending call', () => {
    vi.useFakeTimers()
    const d = createDebouncer(100)
    const a = vi.fn()
    d.run(a)
    d.cancel()
    vi.advanceTimersByTime(500)
    expect(a).not.toHaveBeenCalled()
  })
})
