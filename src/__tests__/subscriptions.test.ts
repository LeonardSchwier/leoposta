import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { unmount } from 'svelte'
import Calendar from '../components/Calendar.svelte'
import { setFetch, mountWith } from './helpers'
import { fmtISODate } from '../lib/calendarView'

const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms)
let target: HTMLDivElement
const calls: string[] = []

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  calls.length = 0
  target = document.createElement('div')
  document.body.appendChild(target)
  const day = fmtISODate(new Date()).replace(/-/g, '')
  setFetch((input: string, init?: RequestInit) => {
    const url = String(input)
    calls.push(`${init?.method ?? 'GET'} ${url.replace(/\?.*/, '')}`)
    const body = url.includes('/subscriptions/s1/events') ? { events: [{ uid: 'e1', summary: 'Founding day', start: day, allDay: true }], warning: 'Holidays: Showing the last copy.' }
      : url.includes('/calendar/subscriptions') ? { subscriptions: [{ id: 's1', name: 'Holidays', host: 'calendar.example.test' }] }
        : url.includes('/calendar/calendars') ? { configured: false, calendars: [] }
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
