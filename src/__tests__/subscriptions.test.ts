import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { unmount } from 'svelte'
import Calendar from '../components/Calendar.svelte'
import { setFetch, mountWith } from './helpers'
import { fmtISODate } from '../lib/calendarView'

const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms)
let target: HTMLDivElement
const calls: string[] = []
let listFails = false
let gone = false

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  calls.length = 0
  listFails = gone = false
  target = document.createElement('div')
  document.body.appendChild(target)
  const day = fmtISODate(new Date()).replace(/-/g, '')
  setFetch((input: string, init?: RequestInit) => {
    const url = String(input)
    calls.push(`${init?.method ?? 'GET'} ${url.replace(/\?.*/, '')}`)
    const refuse = (status: number, error: string) => Promise.resolve({ ok: false, status, statusText: error, json: async () => ({ error }) })
    if (listFails && url.endsWith('/calendar/subscriptions')) return refuse(500, 'The list cannot be read.')
    if (init?.method === 'DELETE') {
      gone = true
      return refuse(404, 'This subscription does not exist any more.')
    }
    const body = url.includes('/subscriptions/s1/events') ? { events: [{ uid: 'e1', summary: 'Founding day', start: day, allDay: true }], warning: 'Holidays: Showing the last copy.' }
      : url.includes('/calendar/subscriptions') ? { subscriptions: gone ? [] : [{ id: 's1', name: 'Holidays', host: 'calendar.example.test' }] }
        : url.includes('/calendar/calendars') ? { configured: listFails, calendars: [] }
          : { calendar: '', addressBook: '' }
    return Promise.resolve({ ok: true, status: 200, json: async () => body })
  })
})

afterEach(() => {
  vi.useRealTimers()
  target.remove()
})

describe('subscribed calendars', () => {
  it('shows their events without a CalDAV account and opens them read-only', async () => {
    const c = mountWith(Calendar, target, { showToast: () => {} })
    await sleep(100)
    expect(target.querySelector('[data-testid="dav-not-configured"]')).toBeNull()
    expect(target.querySelector('.cal-warn')?.textContent).toContain('Showing the last copy')
    expect(target.textContent).not.toContain('Could not load')
    const chip = target.querySelector<HTMLButtonElement>('.chip')!
    expect(chip.textContent).toContain('Founding day')
    chip.click()
    await sleep(100)
    expect(target.querySelector('[aria-label="Founding day"]')?.textContent).toContain('read-only')
    expect(target.querySelector('[aria-label="Edit event"]')).toBeNull()
    chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await sleep(100)
    expect(calls.filter((x) => x.startsWith('DELETE') || x.startsWith('PUT'))).toEqual([])
    unmount(c)
  })

  it('says that the list cannot be read also when the side list is hidden', async () => {
    listFails = true
    localStorage.setItem('leoposta:calendarList', 'hidden')
    const c = mountWith(Calendar, target, { showToast: () => {} })
    await sleep(100)
    expect(target.querySelector('[data-testid="subscriptions"]')).toBeNull()
    expect(target.querySelector('.cal-err')?.textContent).toContain('The list cannot be read.')
    unmount(c)
  })

  it('reads the list again when the subscription to remove is already gone', async () => {
    vi.stubGlobal('confirm', () => true)
    const c = mountWith(Calendar, target, { showToast: () => {} })
    await sleep(100)
    target.querySelector<HTMLButtonElement>('button[aria-label="Remove Holidays"]')!.click()
    await sleep(100)
    expect(target.querySelector('input[aria-label="Holidays"]')).toBeNull()
    expect(target.querySelector('[data-testid="subscriptions"] [role="alert"]')?.textContent).toContain('does not exist')
    vi.unstubAllGlobals()
    unmount(c)
  })

  it('hides the events of an unticked subscription and remembers that', async () => {
    const c = mountWith(Calendar, target, { showToast: () => {} })
    await sleep(100)
    target.querySelector<HTMLInputElement>('input[aria-label="Holidays"]')!.click()
    await sleep(100)
    expect(target.querySelector('.chip')).toBeNull()
    expect(localStorage.getItem('leoposta:hiddenSubscriptions')).toBe('["s1"]')
    unmount(c)
  })
})
