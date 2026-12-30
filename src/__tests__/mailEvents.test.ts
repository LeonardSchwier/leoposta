import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { unmount } from 'svelte'
import FoundEvents from '../components/FoundEvents.svelte'
import { offeredEvents, type FoundEvent } from '../lib/mailEvents'
import { setFetch, mountWith, jsonResponse } from './helpers'

const event: FoundEvent = { uid: 'u1', kind: 'date', title: 'Planung', location: '', start: '20270112T140000', end: '', allDay: false, context: 'am 12.01.2027 um 14 Uhr', ics: 'BEGIN:VCALENDAR' }

describe('offeredEvents', () => {
  const auth = { authservId: 'mx.mailhost.test', receivedBy: 'mx.mailhost.test', spf: 'pass', dkim: [], dmarc: 'pass' }
  const mail = { events: [event], fromAddress: 'max@example.test', auth, flags: [] as string[] }

  it('offers the events of an ordinary mail', () => {
    expect(offeredEvents(mail, false)).toEqual([event])
    expect(offeredEvents({ events: [event] }, false)).toEqual([event])
  })

  it('hides event details until encrypted mail is open', () => {
    expect(offeredEvents({ ...mail, pgp: { encrypted: true, decrypted: false } }, false)).toEqual([])
    expect(offeredEvents({ ...mail, pgp: { encrypted: true } }, false)).toEqual([])
    expect(offeredEvents({ ...mail, pgp: { encrypted: true, decrypted: true } }, false)).toEqual([event])
  })

  it('offers nothing for junk or a sender that failed authentication', () => {
    expect(offeredEvents(mail, true)).toEqual([])
    expect(offeredEvents({ ...mail, flags: ['$Junk'] }, false)).toEqual([])
    expect(offeredEvents({ ...mail, auth: { ...auth, dmarc: 'fail' } }, false)).toEqual([])
    expect(offeredEvents({ ...mail, auth: { ...auth, dmarc: '', spf: 'fail' } }, false)).toEqual([])
  })
})

describe('FoundEvents', () => {
  const tick = () => vi.advanceTimersByTimeAsync(50)
  let target: HTMLDivElement
  let component: Record<string, never>
  let puts: Record<string, unknown>[]
  let accounts: (string | null)[]

  function stub(opts: { configured?: boolean, status?: number } = {}): void {
    setFetch(async (input: string, init?: RequestInit) => {
      const url = String(input)
      accounts.push(new Headers(init?.headers).get('x-account'))
      if (url.includes('/calendar/calendars')) return jsonResponse(200, opts.configured === false ? { configured: false, calendars: [] } : { calendars: [{ href: '/cal/', displayname: 'Work' }] })
      if (url.includes('/defaults')) return jsonResponse(200, { calendar: '', addressBook: '' })
      puts.push(JSON.parse(String(init?.body)))
      const status = opts.status ?? 200
      return jsonResponse(status, status === 200 ? { success: true } : { error: status === 409 ? 'This event is already in your calendar.' : 'CalDAV unreachable' })
    })
  }

  async function start(account = ''): Promise<void> {
    component = mountWith(FoundEvents, target, { events: [event], account })
    await tick()
  }
  const button = () => target.querySelector('button')

  beforeEach(() => {
    vi.useFakeTimers()
    puts = []
    accounts = []
    target = document.createElement('div')
    document.body.append(target)
  })
  afterEach(() => {
    unmount(component)
    target.remove()
    vi.useRealTimers()
  })

  it('adds nothing until asked, then creates once', async () => {
    stub()
    await start()
    expect(target.textContent).toContain('Planung')
    expect(puts).toEqual([])
    button()!.click()
    button()!.click()
    await tick()
    expect(puts).toEqual([{ calendar: '/cal/', ics: 'BEGIN:VCALENDAR', uid: 'u1', create: true }])
    expect(target.querySelector('[role="status"]')?.textContent).toBe('Saved in Work.')
    expect(button()).toBeNull()
  })

  it('uses the account that owns the message for every request', async () => {
    stub()
    await start('second@example.test')
    button()!.click()
    await tick()
    expect(accounts).toEqual(['second@example.test', 'second@example.test', 'second@example.test'])
  })

  it('says so when the event is already there', async () => {
    stub({ status: 409 })
    await start()
    button()!.click()
    await tick()
    expect(target.textContent).toContain('already in your calendar')
    expect(button()).toBeNull()
  })

  it('shows a failure and keeps the button', async () => {
    stub({ status: 502 })
    await start()
    button()!.click()
    await tick()
    expect(target.querySelector('[role="alert"]')?.textContent).toContain('CalDAV unreachable')
    expect(button()).not.toBeNull()
  })

  it('shows nothing without a calendar', async () => {
    stub({ configured: false })
    await start()
    expect(target.textContent?.trim()).toBe('')
  })
})
