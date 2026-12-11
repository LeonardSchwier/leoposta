import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { startRefresh, stopRefresh, getRefreshMode } from '../refresh'
import { loadPersistedRefreshMode, saveRefreshMode } from '../refresh'

class FakeEs {
  static instances: FakeEs[] = []
  readyState = 0
  close = vi.fn(() => { this.readyState = 2 })
  listeners: Record<string, Array<(...a: unknown[]) => void>> = {}
  addEventListener = vi.fn((type: string, fn: (...a: unknown[]) => void) => {
    ;(this.listeners[type] ??= []).push(fn)
  })
  constructor(public url: string) { FakeEs.instances.push(this) }
  emit(type: string) {
    for (const fn of this.listeners[type] ?? []) fn()
  }
}

class MemStorage implements Storage {
  private m = new Map<string, string>()
  get length() { return this.m.size }
  clear() { this.m.clear() }
  getItem(k: string) { return this.m.get(k) ?? null }
  key(i: number) { return [...this.m.keys()][i] ?? null }
  removeItem(k: string) { this.m.delete(k) }
  setItem(k: string, v: string) { this.m.set(k, v) }
}

beforeEach(() => {
  FakeEs.instances = []
  vi.stubGlobal('EventSource', FakeEs)
  vi.stubGlobal('localStorage', new MemStorage())
})
afterEach(() => {
  stopRefresh()
  vi.unstubAllGlobals()
})

describe('startRefresh', () => {
  const tick = () => {}

  it('opens one EventSource for instant mode', () => {
    startRefresh('instant', tick)
    expect(FakeEs.instances).toHaveLength(1)
    expect(getRefreshMode()).toBe('instant')
  })

  it('replaces the stream when started again', () => {
    startRefresh('instant', tick)
    const first = FakeEs.instances[0]
    startRefresh('15m', tick)
    expect(first.close).toHaveBeenCalled()
    expect(getRefreshMode()).toBe('15m')
  })

  it('closes the stream on stopRefresh', () => {
    startRefresh('instant', tick)
    const es = FakeEs.instances[0]
    stopRefresh()
    expect(es.close).toHaveBeenCalledTimes(1)
    expect(getRefreshMode()).toBe('off')
  })

  it('does not open a stream for off mode', () => {
    startRefresh('off', tick)
    expect(FakeEs.instances).toHaveLength(0)
  })

  it('skips a timer tick while a text input has focus', async () => {
    vi.useFakeTimers()
    try {
      const onTick = vi.fn()
      startRefresh('5m', onTick)
      const input = document.createElement('input')
      document.body.appendChild(input)
      input.focus()
      vi.advanceTimersByTime(5 * 60_000)
      expect(onTick).not.toHaveBeenCalled()
      input.blur()
      vi.advanceTimersByTime(5 * 60_000)
      expect(onTick).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('runs onTick when a mailbox-update event arrives (no typing focus)', () => {
    const onTick = vi.fn()
    startRefresh('instant', onTick)
    expect(onTick).not.toHaveBeenCalled()
    const es = FakeEs.instances[0]
    es.emit('mailbox-update')
    expect(onTick).toHaveBeenCalledTimes(1)
  })

  it('refreshes when the stream is ready again after a reconnect, not on the first connect', () => {
    const onTick = vi.fn()
    startRefresh('instant', onTick, '/api/idle')
    const es = FakeEs.instances[0]
    es.emit('ready')
    expect(onTick).not.toHaveBeenCalled()
    es.emit('ready')
    expect(onTick).toHaveBeenCalledTimes(1)
  })

  it('skips onTick for mailbox-update while a text input has focus', () => {
    const onTick = vi.fn()
    startRefresh('instant', onTick)
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    const es = FakeEs.instances[0]
    es.emit('mailbox-update')
    expect(onTick).not.toHaveBeenCalled()
    input.blur()
  })
})

describe('persistence', () => {
  it('default is instant when nothing stored', () => {
    expect(loadPersistedRefreshMode()).toBe('instant')
  })

  it('round-trips through storage', () => {
    saveRefreshMode('60m')
    expect(loadPersistedRefreshMode()).toBe('60m')
  })

  it('returns default for unknown values', () => {
    globalThis.localStorage.setItem('leoposta:refreshInterval', 'bogus')
    expect(loadPersistedRefreshMode()).toBe('instant')
  })
})

describe('instant stream after a suspend and resume', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('opens a new stream when the browser gave up on the old one (readyState closed)', () => {
    const onTick = vi.fn()
    startRefresh('instant', onTick)
    FakeEs.instances[0].readyState = 2
    vi.advanceTimersByTime(15_000)
    expect(FakeEs.instances).toHaveLength(2)
    FakeEs.instances[1].emit('ready')
    expect(onTick).toHaveBeenCalledTimes(1)
  })

  it('leaves a healthy stream alone', () => {
    startRefresh('instant', () => {})
    FakeEs.instances[0].readyState = 1
    vi.advanceTimersByTime(60_000)
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
    expect(FakeEs.instances).toHaveLength(1)
  })

  it('replaces a stream that looks open but is half dead after the clock jumped (suspend)', () => {
    startRefresh('instant', () => {})
    FakeEs.instances[0].readyState = 1
    vi.setSystemTime(Date.now() + 3_600_000)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(FakeEs.instances).toHaveLength(2)
    expect(FakeEs.instances[0].close).toHaveBeenCalled()
  })

  it('replaces the stream when the network comes back, and on focus after a suspend', () => {
    startRefresh('instant', () => {})
    FakeEs.instances[0].readyState = 1
    window.dispatchEvent(new Event('online'))
    expect(FakeEs.instances).toHaveLength(2)
    FakeEs.instances[1].readyState = 1
    vi.setSystemTime(Date.now() + 3_600_000)
    window.dispatchEvent(new Event('focus'))
    expect(FakeEs.instances).toHaveLength(3)
  })

  it('stops watching on stopRefresh and in the other modes', () => {
    startRefresh('instant', () => {})
    startRefresh('5m', () => {})
    window.dispatchEvent(new Event('online'))
    stopRefresh()
    window.dispatchEvent(new Event('online'))
    vi.advanceTimersByTime(60_000)
    expect(FakeEs.instances).toHaveLength(1)
  })
})
