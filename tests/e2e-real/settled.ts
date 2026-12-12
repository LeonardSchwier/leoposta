import type { Page, Request } from '@playwright/test'

interface Tracker {
  pending: Set<Request>
  waiters: Set<() => void>
}

const trackers = new WeakMap<Page, Tracker>()

export function trackRequests(page: Page) {
  const t: Tracker = { pending: new Set(), waiters: new Set() }
  const done = (r: Request) => {
    t.pending.delete(r)
    if (t.pending.size === 0) for (const w of [...t.waiters]) w()
  }
  page.on('request', (r) => { if (!/\/api\/(idle|offline\/events)/.test(r.url())) t.pending.add(r) })
  page.on('requestfinished', done)
  page.on('requestfailed', done)
  trackers.set(page, t)
}

async function noRequestsInFlight(page: Page) {
  const t = trackers.get(page)
  if (!t) throw new Error('trackRequests(page) was not called for this page')
  while (t.pending.size > 0) {
    await new Promise<void>((resolve) => {
      const wake = () => { t.waiters.delete(wake); resolve() }
      t.waiters.add(wake)
    })
  }
}

export async function nextFrame(page: Page) {
  await page.waitForFunction(() => true, undefined, { polling: 'raf' })
}

export async function settled(page: Page) {
  for (;;) {
    await noRequestsInFlight(page)
    await page.waitForFunction(() => document.fonts.status === 'loaded', undefined, { polling: 'raf' })
    await page.waitForFunction(() => true, undefined, { polling: 'raf' })
    const t = trackers.get(page)!
    if (t.pending.size === 0) return
  }
}

type IdleWindow = Window & { __idleReady?: boolean }

export async function watchIdleReady(page: Page) {
  await page.addInitScript(() => {
    const Native = window.EventSource
    window.EventSource = class extends Native {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init)
        if (String(url).includes('/api/idle')) this.addEventListener('ready', () => { (window as IdleWindow).__idleReady = true })
      }
    }
  })
}

export async function idleStreamReady(page: Page) {
  await page.waitForFunction(() => (window as IdleWindow).__idleReady === true)
}
