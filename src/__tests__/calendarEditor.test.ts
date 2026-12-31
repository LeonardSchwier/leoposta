import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { unmount } from 'svelte'
import Calendar from '../components/Calendar.svelte'
import { setFetch, mountWith, jsonResponse, type TestInit } from './helpers'

const tick = (ms = 50) => vi.advanceTimersByTimeAsync(ms)

let target: HTMLDivElement
let component: Record<string, never>
let events: Record<string, unknown>[]
let saved: { calendar: string, ics: string }[]
let toasts: string[]
let holdSave: Promise<void> | null
let holdEvents: Promise<void> | null
let failedLoad: boolean
let rejectDelete: boolean
let moveResult: { queued?: boolean, sourceQueued?: boolean }
let deletes: string[]
let removedBodies: unknown[]
const displayedRevision = '3b'.repeat(32)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 2, 10, 12))
  localStorage.clear()
  events = []
  saved = []
  toasts = []
  holdSave = null
  holdEvents = null
  failedLoad = false
  rejectDelete = false
  moveResult = {}
  deletes = []
  removedBodies = []
  setFetch(async (input: string, init?: TestInit) => {
    const url = String(input)
    if (url.includes('/calendar/calendars')) return jsonResponse(200, { calendars: [{ href: 'cal1', displayname: 'Work' }, { href: 'cal2', displayname: 'Home' }] })
    if (url.includes('/calendar/events')) {
      await holdEvents
      if (failedLoad) return jsonResponse(503, { error: 'Calendar unavailable' })
      return jsonResponse(200, { events: url.includes('cal1') ? events : [] })
    }
    if (url.includes('/calendar/event') && init?.method === 'DELETE') {
      deletes.push(url)
      removedBodies.push(JSON.parse(init.body ?? '{}'))
      await holdSave
      return rejectDelete ? jsonResponse(409, { error: 'Not deleted' }) : jsonResponse(200, { success: true })
    }
    if (url.includes('/calendar/event') && init?.method === 'PUT') {
      await holdSave
      saved.push(JSON.parse(init.body ?? '{}'))
      return jsonResponse(200, { success: true, ...moveResult })
    }
    if (url.includes('/contacts/calendars')) return jsonResponse(200, { addressBooks: [] })
    if (url.includes('/defaults')) return jsonResponse(200, { calendar: '', addressBook: '' })
    return jsonResponse(404, {})
  })
  target = document.createElement('div')
  document.body.appendChild(target)
})

afterEach(() => {
  unmount(component)
  target.remove()
  vi.useRealTimers()
})

async function start(): Promise<void> {
  component = mountWith(Calendar, target, { showToast: (m: string) => { toasts.push(m) } })
  await tick()
}

const q = <T extends Element = HTMLElement>(sel: string) => target.querySelector(sel) as unknown as T
const field = (label: string) => {
  const byAria = target.querySelector(`.modal [aria-label="${label}"]`)
  if (byAria) return byAria as HTMLInputElement
  const l = [...target.querySelectorAll('.modal label')].find((x) => x.querySelector('span')?.textContent === label)
  return l!.querySelector('input, select, textarea') as HTMLInputElement
}
const button = (text: string) => [...target.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement

async function set(label: string, value: string): Promise<void> {
  const el = field(label)
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
  await tick()
}

async function newEvent(): Promise<void> {
  button('+ New event').click()
  await tick()
}

const key = (el: Element, k: string, init: KeyboardEventInit = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))

describe('event editor: End follows Start', () => {
  it('keeps the duration when the start date or time changes', async () => {
    await start()
    await newEvent()
    await set('Start', '2026-03-20')
    expect(field('End').value).toBe('2026-03-20')
    await set('Start time', '23:30')
    expect(field('End').value).toBe('2026-03-21')
    expect(field('End time').value).toBe('00:30')
  })
  it('keeps the length of an all-day span', async () => {
    events = [{ uid: 'a', summary: 'Trip', start: '20260312', end: '20260315', allDay: true }]
    await start()
    q<HTMLButtonElement>('.chip').click()
    await tick()
    await set('Start', '2026-03-20')
    expect(field('End').value).toBe('2026-03-22')
  })
  it('moves the default "Repeat until" with the start', async () => {
    await start()
    await newEvent()
    await set('Repeat', 'WEEKLY')
    await set('Ends', 'until')
    await set('Start', '2026-05-04')
    expect(field('Repeat until').value).toBe('2026-08-04')
  })
  it('moves the default "Repeat until" of an existing event too', async () => {
    events = [{ uid: 'a', summary: 'Once', start: '20260312', end: '20260313', allDay: true }]
    await start()
    q<HTMLButtonElement>('.chip').click()
    await tick()
    await set('Repeat', 'WEEKLY')
    await set('Ends', 'until')
    await set('Start', '2026-05-04')
    expect(field('Repeat until').value).toBe('2026-08-04')
  })
  it('shows times after All-day is unticked', async () => {
    events = [{ uid: 'a', summary: 'Trip', start: '20260312', end: '20260313', allDay: true }]
    await start()
    q<HTMLButtonElement>('.chip').click()
    await tick()
    ;(q<HTMLInputElement>('.modal .chk input')).click()
    await tick()
    expect(field('Start time').value).toBe('09:00')
    expect(field('End time').value).toBe('10:00')
  })
})

describe('"+N more" shows the hidden events', () => {
  const many = () => Array.from({ length: 14 }, (_, i) => ({ uid: `e${i}`, summary: `Item ${i}`, start: '20260312', end: '20260313', allDay: true }))

  it('month view opens that week with every event, not a new event', async () => {
    events = many()
    await start()
    q('.cell[data-date="2026-03-12"] .more').click()
    await tick()
    expect(q('.modal')).toBeNull()
    expect(q('.grid.week')).not.toBeNull()
    expect(target.querySelectorAll('.cell[data-date="2026-03-12"] .chip')).toHaveLength(14)
  })
  it('year view does the same', async () => {
    events = many()
    await start()
    button('Year').click()
    await tick()
    q('.year-cell[data-date="2026-03-12"] .year-more').click()
    await tick()
    expect(q('.modal')).toBeNull()
    expect(target.querySelectorAll('.cell[data-date="2026-03-12"] .chip')).toHaveLength(14)
  })
})

describe('closing the editor', () => {
  async function saving(): Promise<() => void> {
    let release = () => {}
    holdSave = new Promise<void>((r) => { release = r })
    await start()
    await newEvent()
    await set('Title', 'Lunch')
    button('Create').click()
    await tick()
    return release
  }
  const press = (el: Element) => el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))

  it('is blocked while the save runs', async () => {
    const release = await saving()
    button('Cancel').click()
    key(window.document.body, 'Escape')
    press(q('.modal-back'))
    q('.modal-back').click()
    await tick()
    expect(q('.modal')).not.toBeNull()
    release()
    await tick()
    expect(q('.modal')).toBeNull()
  })
  it('the backdrop closes only when the press started on it', async () => {
    await start()
    await newEvent()
    press(q('.modal input'))
    q('.modal-back').click()
    await tick()
    expect(q('.modal')).not.toBeNull()
    press(q('.modal-back'))
    q('.modal-back').click()
    await tick()
    expect(q('.modal')).toBeNull()
  })
})

describe('editor keyboard', () => {
  it('focuses Title, saves on Enter and gives the focus back', async () => {
    await start()
    button('+ New event').focus()
    await newEvent()
    expect(document.activeElement).toBe(field('Title'))
    await set('Title', 'Lunch')
    key(field('Title'), 'Enter')
    await tick()
    expect(saved).toHaveLength(1)
    expect(q('.modal')).toBeNull()
    expect(document.activeElement).toBe(button('+ New event'))
  })
  it('keeps Tab inside and closes on Escape', async () => {
    await start()
    await newEvent()
    const last = button('Create')
    last.focus()
    key(last, 'Tab')
    expect(document.activeElement).toBe(q('.modal select'))
    key(q('.modal select'), 'Tab', { shiftKey: true })
    expect(document.activeElement).toBe(last)
    key(last, 'Escape')
    await tick()
    expect(q('.modal')).toBeNull()
  })
})

describe('event identity during a DAV update', () => {
  const planned = { uid: 'plan', href: 'cal1/project.ics', summary: 'Planning', start: '20260313', allDay: true }

  const displayedIcs = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:plan', 'DTSTART;VALUE=DATE:20260313', 'SUMMARY:Planning', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')

  it('loads the confirmed filename and details when reopening a draft after it was uploaded', async () => {
    events = [{ ...planned, draftRevision: displayedRevision, etag: '' }]
    await start()
    events = [{ ...planned, href: 'cal1/safe.ics', location: 'New room', etag: 'confirmed' }]
    q('.chip').click()
    await tick()
    expect(field('Location').value).toBe('New room')
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      button('Delete').click()
      await tick()
      expect(deletes).toHaveLength(1)
      const parameters = new URL(deletes[0], 'https://app.example.test').searchParams
      expect(parameters.get('href')).toBe('cal1/safe.ics')
      expect(parameters.get('etag')).toBe('confirmed')
      expect(removedBodies).toEqual([{}])
    } finally {
      confirm.mockRestore()
    }
  })

  it('does not open a different occurrence after the queued one disappeared', async () => {
    events = [{ ...planned, draftRevision: displayedRevision, etag: '' }]
    await start()
    events = [{ ...planned, start: '20260314', etag: 'newer' }]
    q('.chip').click()
    await tick()
    expect(q('.modal')).toBeNull()
    expect(toasts.join(' ')).toContain('changed')
    expect(deletes).toEqual([])
  })

  it('does not replace a new editor with a late confirmation of a draft', async () => {
    events = [{ ...planned, draftRevision: displayedRevision, etag: '' }]
    await start()
    let release!: () => void
    holdEvents = new Promise<void>(resolve => { release = resolve })
    try {
      q('.chip').click()
      await tick()
      expect(q('.modal')).toBeNull()
      await newEvent()
      await set('Title', 'Independent appointment')
      events = [{ ...planned, etag: 'confirmed' }]
    } finally {
      release()
      await tick()
    }
    expect(field('Title').value).toBe('Independent appointment')
  })

  it('includes the original collection and ETag and skips the second request for an atomic move', async () => {
    moveResult = { queued: true, sourceQueued: true }
    events = [{ ...planned, ics: displayedIcs, draftRevision: displayedRevision, etag: '"original"' }]
    await start()
    q('.chip').click()
    await tick()
    await set('Target calendar', 'cal2')
    button('Save changes').click()
    await tick()
    expect(deletes).toEqual([])
    expect(saved).toMatchObject([{
      calendar: 'cal2', from: planned.href, draftRevision: displayedRevision,
      moveSource: { calendar: 'cal1', etag: '"original"' }
    }])
    expect(q('.modal')).toBeNull()
  })

  for (const [result, description] of [[{}, 'direct'], [{ queued: true }, 'legacy queued']] as const) {
    it('sends the source removal after a ' + description + ' save', async () => {
      moveResult = result
      events = [{ ...planned, etag: 'move-v1' }]
      await start()
      q('.chip').click()
      await tick()
      await set('Target calendar', 'cal2')
      button('Save changes').click()
      await tick()
      expect(saved).toHaveLength(1)
      expect(deletes).toHaveLength(1)
      const parameters = new URL(deletes[0], 'https://app.example.test').searchParams
      expect(parameters.get('calendar')).toBe('cal1')
      expect(parameters.get('href')).toBe(planned.href)
      expect(parameters.get('moved')).toBe('1')
      expect(parameters.get('etag')).toBe('move-v1')
    })
  }

  it('retires all old occurrences before a delayed response, including when a calendar fails to reload', async () => {
    events = [planned, { ...planned, start: '20260314' }, { ...planned, href: 'cal1/other.ics', start: '20260315', summary: 'Other' }]
    await start()
    expect(target.querySelectorAll('.chip')).toHaveLength(3)
    q('.chip').click()
    await tick()
    await set('Target calendar', 'cal2')
    let release!: () => void
    holdEvents = new Promise<void>(resolve => { release = resolve })
    try {
      button('Save changes').click()
      await tick()
      expect(saved).toMatchObject([{ calendar: 'cal2', from: planned.href }])
      expect(q('.modal')).toBeNull()
      expect([...target.querySelectorAll('.chip')].map(entry => entry.textContent?.trim())).toEqual(['Other'])
    } finally {
      failedLoad = true
      release()
      await tick()
    }
    expect(q('.cal-err')?.textContent).toContain('Calendar unavailable')
    expect(q('.chip')).toBeNull()
    events = []
    failedLoad = false
    button('Retry').click()
    await tick()
    expect(q('.cal-err')).toBeNull()
    expect(q('.chip')).toBeNull()
  })

  it('prevents opening a context-deleted series while its request is pending', async () => {
    events = [planned, { ...planned, start: '20260314' }]
    await start()
    let release!: () => void
    holdSave = new Promise<void>(resolve => { release = resolve })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const old = q('.chip')
    try {
      old.dispatchEvent(new MouseEvent('contextmenu', { cancelable: true, bubbles: true }))
      await tick()
      expect(q('.chip')).toBeNull()
      old.click()
      old.dispatchEvent(new MouseEvent('contextmenu', { cancelable: true, bubbles: true }))
      await tick()
      expect(q('.modal')).toBeNull()
      expect(confirm).toHaveBeenCalledOnce()
    } finally {
      events = []
      release()
      await tick()
      confirm.mockRestore()
    }
    expect(q('.chip')).toBeNull()
  })

  it('sends the displayed version when editing an existing resource', async () => {
    events = [{ ...planned, etag: 'seen-v1' }]
    await start()
    q('.chip').click()
    await tick()
    await set('Title', 'Changed')
    button('Save changes').click()
    await tick()
    expect(saved).toMatchObject([{ href: planned.href, etag: 'seen-v1' }])
  })

  it('keeps the original resource available after a rejected deletion', async () => {
    events = [{ ...planned, etag: 'old&version', ics: displayedIcs, draftRevision: displayedRevision }]
    await start()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      rejectDelete = true
      q('.chip').dispatchEvent(new MouseEvent('contextmenu', { cancelable: true, bubbles: true }))
      await tick()
      expect(new URL(deletes[0], 'https://app.example.test').searchParams.get('etag')).toBe('old&version')
      expect(removedBodies).toEqual([{ draftRevision: displayedRevision }])
      expect(toasts.join(' ')).toContain('Not deleted')
      q('.chip').click()
      await tick()
      expect(field('Title').value).toBe('Planning')
    } finally {
      confirm.mockRestore()
    }
  })
})

describe('saving', () => {
  it('ticks the calendar the event went into', async () => {
    await start()
    q<HTMLInputElement>('.cal-item input[aria-label="Home"]').click()
    await tick()
    await newEvent()
    await set('Target calendar', 'cal1')
    q<HTMLSelectElement>('.modal select').value = 'cal2'
    q('.modal select').dispatchEvent(new Event('change', { bubbles: true }))
    await set('Title', 'Lunch')
    button('Create').click()
    await tick()
    expect(q<HTMLInputElement>('.cal-item input[aria-label="Home"]').checked).toBe(true)
  })
  it('saves "Name <address>" as an address with a name', async () => {
    await start()
    await newEvent()
    await set('Title', 'Lunch')
    const attendees = q<HTMLInputElement>('.modal input.ra-input')
    attendees.value = 'Bob <bob@example.test>'
    attendees.dispatchEvent(new Event('input', { bubbles: true }))
    await tick(300)
    button('Create').click()
    await tick()
    expect(saved[0].ics.replace(/\r\n /g, '')).toContain('ATTENDEE;CN=Bob;RSVP=TRUE:mailto:bob@example.test\r\n')
  })
  it('names an attendee entry that is not an address and saves nothing', async () => {
    await start()
    await newEvent()
    await set('Title', 'Lunch')
    const attendees = q<HTMLInputElement>('.modal input.ra-input')
    attendees.value = 'bob@example.test, Carol'
    attendees.dispatchEvent(new Event('input', { bubbles: true }))
    await tick(300)
    button('Create').click()
    await tick()
    expect(toasts.join()).toContain('"Carol" is not an email address')
    expect(saved).toHaveLength(0)
  })
  it('a date with its own override is changed alone and says so', async () => {
    const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:s', 'DTSTART:20260310T100000Z', 'DTEND:20260310T110000Z', 'RRULE:FREQ=DAILY;COUNT=5', 'SUMMARY:Series', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:s', 'RECURRENCE-ID:20260312T100000Z', 'DTSTART:20260312T120000Z', 'DTEND:20260312T130000Z', 'SUMMARY:Special', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
    events = [{ href: 'cal1/s.ics', etag: 'override-r1', draftRevision: displayedRevision, uid: 's', summary: 'Special', start: '20260312T120000Z', end: '20260312T130000Z', recurring: true, rrule: 'FREQ=DAILY;COUNT=5', recurrenceId: '20260312T100000Z', ics }]
    await start()
    q<HTMLButtonElement>('.chip').click()
    await tick()
    expect(q('.modal').textContent).toContain('this date only')
    expect(q('.modal [data-testid="repeat"]')).toBeNull()
    await set('Title', 'Special 2')
    button('Save changes').click()
    await tick()
    expect(saved).toMatchObject([{ href: 'cal1/s.ics', etag: 'override-r1', draftRevision: displayedRevision }])
    const [series, override] = saved[0].ics.split('BEGIN:VEVENT').slice(1)
    expect(saved[0]).not.toHaveProperty('baseIcs')
    expect(series).toContain('SUMMARY:Series')
    expect(override).toContain('SUMMARY:Special 2')
  })
})

describe('import', () => {
  it('the file input can be reached by keyboard and shows when it is disabled', async () => {
    await start()
    const input = q<HTMLInputElement>('.import-btn input')
    expect(input.classList.contains('vh')).toBe(true)
    input.focus()
    expect(document.activeElement).toBe(input)
    expect(q('.import-btn').classList.contains('disabled')).toBe(false)
  })
  it('looks disabled without a calendar', async () => {
    setFetch(async (input: string) => jsonResponse(200, String(input).includes('/calendar/calendars') ? { calendars: [] } : {}))
    await start()
    expect(q('.import-btn').classList.contains('disabled')).toBe(true)
  })
})

describe('explicit series resources from a previous calendar copy', () => {
  it.each([
    ['RDATE;VALUE=DATE:20260314'],
    ['EXDATE;VALUE=DATE:20260317'],
    ['END:VEVENT', 'BEGIN:VEVENT', 'UID:sibling', 'RECURRENCE-ID;VALUE=DATE:20260314', 'DTSTART;VALUE=DATE:20260315'],
  ])('guards both delete paths even when an older response says recurring=false: %s', async (...extra) => {
    const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:sibling', 'DTSTART;VALUE=DATE:20260312',
      'SUMMARY:Stored dates', ...extra, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
    events = [{ uid: 'sibling', summary: 'Stored dates', start: '20260312', allDay: true, recurring: false, ics }]
    await start()
    const warning = vi.spyOn(window, 'confirm').mockReturnValue(false)
    try {
      q('.chip').dispatchEvent(new MouseEvent('contextmenu', { cancelable: true, bubbles: true }))
      await tick()
      expect(warning).toHaveBeenLastCalledWith('Delete this event and all its repetitions?')
      q('.chip').click()
      await tick()
      expect(q('.modal')).not.toBeNull()
      expect(q('.modal .primary')).toBeNull()
      expect(q('.scope')).toBeNull()
      expect(button('Delete')).toBeUndefined()
      expect(button('Delete this date')).toBeUndefined()
      button('Delete all dates').click()
      await tick()
      expect(warning).toHaveBeenCalledTimes(2)
      expect(warning).toHaveBeenLastCalledWith('Delete this event and all its repetitions?')
      expect(saved).toEqual([])
      expect(deletes).toEqual([])
      button('Cancel').click()
      await tick()
      expect(q('.modal')).toBeNull()
    } finally {
      warning.mockRestore()
    }
  })
})
