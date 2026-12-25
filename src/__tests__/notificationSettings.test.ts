import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import { get } from 'svelte/store'
import NotificationSettings from '../components/NotificationSettings.svelte'
import { newMailSwitch, openNewMailStream, showNotification } from '../lib/newMailNotify'
import { setAccounts, type MailAccount } from '../store'

const EMAIL = 'erika@example.test'
let target: HTMLDivElement
const realFetch = globalThis.fetch

beforeEach(() => {
  vi.useFakeTimers()
  target = document.createElement('div')
  document.body.appendChild(target)
  setAccounts([{ id: 'a', email: EMAIL } as MailAccount])
  newMailSwitch.set(false)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  globalThis.fetch = realFetch
  target.remove()
})

async function show() {
  const c = mount(NotificationSettings, { target })
  await vi.advanceTimersByTimeAsync(20)
  flushSync()
  return c
}

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

describe('NotificationSettings', () => {
  it('cannot be switched while the saved settings could not be loaded', async () => {
    globalThis.fetch = (async () => answer({ error: 'down' }, 500)) as typeof fetch
    const c = await show()
    expect((target.querySelector('input') as HTMLInputElement).disabled).toBe(true)
    expect(target.querySelector('[role="alert"]')!.textContent).toContain('could not be loaded')
    unmount(c)
  })

  it('lets a folder that is gone be unticked, asks for permission here, and turns listening on', async () => {
    vi.stubGlobal('Notification', Object.assign(function () {}, { permission: 'default', requestPermission: async () => 'default' }))
    globalThis.fetch = (async (url: string) => String(url).includes('/folders')
      ? answer({ folders: [{ id: 'INBOX', name: 'INBOX' }] })
      : answer({ enabled: true, folders: { [EMAIL]: ['INBOX', 'Old'] } })) as typeof fetch
    const c = await show()
    expect(target.textContent).toContain('Old (no longer there)')
    expect(target.textContent).toContain('Allow notifications')
    expect(get(newMailSwitch)).toBe(true)
    unmount(c)
  })
})

describe('openNewMailStream', () => {
  it('opens a new stream when the old one was closed for good, and stops on close', async () => {
    const made: { readyState: number, closed: boolean }[] = []
    vi.stubGlobal('EventSource', class {
      readyState = 1
      closed = false
      constructor() { made.push(this) }
      addEventListener() {}
      close() { this.closed = true }
    })
    const close = openNewMailStream('/stream')(() => {})
    await vi.advanceTimersByTimeAsync(16_000)
    expect(made).toHaveLength(1)
    made[0].readyState = 2
    await vi.advanceTimersByTimeAsync(16_000)
    expect(made).toHaveLength(2)
    close()
    expect(made[1].closed).toBe(true)
    made[1].readyState = 2
    await vi.advanceTimersByTimeAsync(32_000)
    expect(made).toHaveLength(2)
  })
})

describe('showNotification', () => {
  it('goes through the service worker where a page may not construct one', async () => {
    const shown: string[] = []
    vi.stubGlobal('Notification', Object.assign(function () { throw new TypeError('Illegal constructor') }, { permission: 'granted' }))
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => ({ showNotification: async (title: string) => { shown.push(title) } }) } })
    showNotification({ title: 'Anna', body: 'hello', tag: 't' }, () => {})
    await vi.advanceTimersByTimeAsync(1)
    expect(shown).toEqual(['Anna'])
  })
})
