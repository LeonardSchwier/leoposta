// A newer toast must stay its full time: the timer of an earlier one must not
// clear it (App.svelte showed every toast with its own setTimeout).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { toastController } from '../lib/toastTimer'

afterEach(() => { vi.useRealTimers() })

describe('toastController', () => {
  it('a newer toast stays its full time; the earlier timer does not clear it', () => {
    vi.useFakeTimers()
    let shown = ''
    const show = toastController((m) => { shown = m })
    show('First', 3000)
    vi.advanceTimersByTime(2000)
    show('Second', 3000)
    vi.advanceTimersByTime(1500) // the first toast's 3 s are over
    expect(shown).toBe('Second')
    vi.advanceTimersByTime(1500)
    expect(shown).toBe('')
  })

  it('a long toast is not cut short by a short one before it', () => {
    vi.useFakeTimers()
    let shown = ''
    const show = toastController((m) => { shown = m })
    show('Short', 1000)
    show('Long', 6000)
    vi.advanceTimersByTime(5000)
    expect(shown).toBe('Long')
    vi.advanceTimersByTime(1000)
    expect(shown).toBe('')
  })
})
