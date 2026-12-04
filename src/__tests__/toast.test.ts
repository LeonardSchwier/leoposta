// @vitest-environment jsdom
// The toast slides in, and on dismissal fades out quickly instead of
// vanishing. While it fades it is no longer the status message: no role, no
// test id, hidden from assistive tech, and never blocks the pointer.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import ToastHarness from './ToastHarness.svelte'
import { MOTION } from '../lib/motion'

let target: HTMLDivElement
let app: ReturnType<typeof mount> & { setMessage: (m: string) => void }
let reduced = false

beforeEach(() => {
  vi.useFakeTimers()
  reduced = false
  window.matchMedia = ((q: string) => ({ matches: reduced && q === '(prefers-reduced-motion: reduce)', media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  target = document.createElement('div')
  document.body.appendChild(target)
  app = mount(ToastHarness, { target }) as typeof app
  flushSync()
})
afterEach(() => {
  unmount(app)
  vi.useRealTimers()
  document.body.innerHTML = ''
})

const live = () => target.querySelector('[data-testid="toast"]')
const any = () => target.querySelector('.toast')

describe('Toast', () => {
  it('shows nothing without a message', () => {
    expect(any()).toBeNull()
  })

  it('shows the message as a status', () => {
    app.setMessage('Archived')
    flushSync()
    expect(live()?.textContent).toBe('Archived')
    expect(live()?.getAttribute('role')).toBe('status')
    expect(any()?.classList.contains('leaving')).toBe(false)
  })

  it('fades out on dismissal, then is removed', () => {
    app.setMessage('Archived')
    flushSync()
    app.setMessage('')
    flushSync()
    // The status is gone at once…
    expect(live()).toBeNull()
    // …while the text fades out, hidden from assistive tech.
    const leaving = any()
    expect(leaving?.classList.contains('leaving')).toBe(true)
    expect(leaving?.getAttribute('aria-hidden')).toBe('true')
    expect(leaving?.getAttribute('role')).toBeNull()
    vi.advanceTimersByTime(MOTION.exit + 1)
    flushSync()
    expect(any()).toBeNull()
  })

  it('a new message during the fade-out comes back at once and stays', () => {
    app.setMessage('Archived')
    flushSync()
    app.setMessage('')
    flushSync()
    app.setMessage('Moved to Trash')
    flushSync()
    expect(live()?.textContent).toBe('Moved to Trash')
    vi.advanceTimersByTime(MOTION.exit * 3)
    flushSync()
    expect(live()?.textContent).toBe('Moved to Trash')
  })

  it('under reduced motion it leaves at once', () => {
    reduced = true
    app.setMessage('Archived')
    flushSync()
    app.setMessage('')
    flushSync()
    expect(any()).toBeNull()
  })
})
