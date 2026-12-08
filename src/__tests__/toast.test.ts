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
    expect(live()).toBeNull()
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

describe('Toast buttons (libadwaita toast)', () => {
  type Harness = typeof app & { setMessage: (m: string, a?: { label: string, run: () => void } | null) => void, dismissals: () => number }
  const h = () => app as Harness

  it('every toast has a Close button that dismisses it', () => {
    h().setMessage('Draft saved')
    flushSync()
    const close = live()!.querySelector('button[aria-label="Close notification"]') as HTMLButtonElement
    expect(close.querySelector('[data-icon="close"]')).not.toBeNull()
    expect(live()!.textContent).toBe('Draft saved')
    close.click()
    flushSync()
    expect(h().dismissals()).toBe(1)
    expect(live()).toBeNull()
  })

  it('an action button runs once and dismisses the toast; a second click does nothing', () => {
    const run = vi.fn()
    h().setMessage('Moved to Trash', { label: 'Undo', run })
    flushSync()
    const undo = [...live()!.querySelectorAll('button')].find((b) => b.textContent === 'Undo') as HTMLButtonElement
    undo.click()
    undo.click()
    flushSync()
    expect(run).toHaveBeenCalledTimes(1)
    expect(h().dismissals()).toBe(1)
    expect(any()?.querySelector('button')).toBeFalsy()
  })
})
