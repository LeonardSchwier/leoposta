import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { unmount } from 'svelte'
import TimeGrid from '../components/TimeGrid.svelte'
import Calendar from '../components/Calendar.svelte'
import { setFetch, mountWith } from './helpers'

const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms)
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function stubFetch(): void {
  const handler = (input: string) => {
    const url = String(input)
    let body: unknown = null
    let ok = true
    if (url.includes('/calendar/calendars')) {
      body = { calendars: [{ href: 'cal1', displayname: 'Work' }] }
    } else if (url.includes('/calendar/events')) {
      body = { events: [] }
    } else if (url.includes('/contacts/calendars')) {
      body = { addressBooks: [{ uri: 'b1', name: 'B' }] }
    } else if (url.includes('/contacts?book=b1')) {
      body = { contacts: [{ uid: 'c1', name: 'Jane Doe', email: 'jane@example.com', org: 'Acme' }] }
    } else {
      ok = false
    }
    return Promise.resolve({
      ok,
      status: ok ? 200 : 404,
      json: async () => body
    })
  }
  setFetch((input: string) => handler(input))
}

beforeAll(() => {
  stubFetch()
})

function makeTarget(): HTMLDivElement {
  const el = document.createElement('div')
  document.body.appendChild(el)
  return el
}

let target: HTMLDivElement

beforeEach(() => {
  target = makeTarget()
  localStorage.clear()
})

afterEach(() => {
  target.remove()
})

async function openEditor(tgt: HTMLDivElement): Promise<void> {
  const btn = tgt.querySelector('button.add-evt') as HTMLButtonElement
  expect(btn).not.toBeNull()
  btn.click()
  await sleep(150)
  expect(tgt.querySelector('.modal')).not.toBeNull()
}

function attendeesLabel(tgt: HTMLDivElement): HTMLLabelElement {
  const lbl = Array.from(tgt.querySelectorAll('label')).find(
    (l) => l.querySelector('span')?.textContent === 'Attendees'
  ) as HTMLLabelElement | undefined
  expect(lbl, 'Attendees label should exist').toBeDefined()
  return lbl!
}

describe('Calendar Attendees field uses shared RecipientAutocomplete', () => {
  it('input inside the Attendees label is the autocomplete input (class ra-input)', async () => {
    const c = mountWith(Calendar, target, { showToast: () => {} })
    await sleep(200)
    await openEditor(target)
    const label = attendeesLabel(target)
    const input = label.querySelector('input') as HTMLInputElement
    expect(input, 'Attendees input should exist').not.toBeNull()
    expect(input.classList.contains('ra-input')).toBe(true)
    unmount(c)
  })

  it('typing a letter shows the suggested contact; Enter commits the email', async () => {
    const c = mountWith(Calendar, target, { showToast: () => {} })
    await sleep(250)
    await openEditor(target)
    const label = attendeesLabel(target)
    const input = label.querySelector('input.ra-input') as HTMLInputElement
    expect(input, 'Attendees autocomplete input should exist').not.toBeNull()
    input.value = 'j'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await sleep(300)
    const row = target.querySelector('.suggestion')
    expect(row, 'suggestion row should exist for "j"').not.toBeNull()
    expect(row!.textContent).toContain('Jane')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await sleep(60)
    expect(input.value).toBe('jane@example.com')
    expect(target.querySelector('.suggestions')).toBeNull()
    unmount(c)
  })

  it('empty value in the field -> no dropdown (covers empty-books case on the wire)', async () => {
    const c = mountWith(Calendar, target, { showToast: () => {} })
    await sleep(250)
    await openEditor(target)
    const label = attendeesLabel(target)
    const input = label.querySelector('input.ra-input') as HTMLInputElement
    expect(input, 'Attendees autocomplete input should exist').not.toBeNull()
    expect(input.value).toBe('')
    expect(target.querySelector('.suggestions')).toBeNull()
    unmount(c)
  })
})

it('converts an existing reminder in both directions on All-day change', async () => {
  const calendar = mountWith(Calendar, target, { showToast: () => {} })
  await sleep(200)
  await openEditor(target)
  const labels = Array.from(target.querySelectorAll('label'))
  const allDay = labels.find((l) => l.textContent.includes('All-day'))!.querySelector('input')!
  const reminder = labels.find((l) => l.querySelector('span')?.textContent === 'Reminder')!.querySelector('select')!
  reminder.value = '-900'
  reminder.dispatchEvent(new Event('change', { bubbles: true }))
  allDay.click()
  await sleep(0)
  expect(reminder.value).toBe('32400')
  allDay.click()
  await sleep(0)
  expect(reminder.value).toBe('-900')
  await unmount(calendar)
})

it('cancels a resize released outside the columns', async () => {
  const onshift = vi.fn()
  const event = { id: 'one', start: '20260310T090000', end: '20260310T103000', summary: 'Meeting' }
  const grid = mountWith(TimeGrid, target, {
    days: [new Date(2026, 2, 10)], eventsFor: () => [event], selected: null, keyOf: () => event.id,
    onshift, onopen: vi.fn(), ondelete: vi.fn(), oncreate: vi.fn(), creatable: true
  })
  const handle = target.querySelector('.resize')!
  const chip = target.querySelector('.chip')!
  Object.defineProperty(chip, 'setPointerCapture', { value: vi.fn() })
  const hits = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [] })
  try {
    const down = new MouseEvent('pointerdown', { bubbles: true, button: 0 })
    Object.defineProperty(down, 'pointerType', { value: 'mouse' })
    handle.dispatchEvent(down)
    chip.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientY: 48 }))
    expect(onshift).not.toHaveBeenCalled()
  } finally {
    if (hits) Object.defineProperty(document, 'elementsFromPoint', hits)
    else Reflect.deleteProperty(document, 'elementsFromPoint')
    await unmount(grid)
  }
})
