import { describe, it, expect, beforeAll, beforeEach, vi, afterEach } from 'vitest'
import { unmount } from 'svelte'
import RecipientAutocomplete from '../components/RecipientAutocomplete.svelte'
import ParentWrapper from './ParentWrapper.svelte'
import { setFetch, mountWith } from './helpers'

const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms)
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function pickBody(u: string): unknown {
  if (u.includes('/contacts/calendars')) {
    return { addressBooks: [{ uri: 'b1', name: 'B' }] }
  }
  if (u.includes('/contacts?book=b1')) {
    return {
      contacts: [
        { uid: 'c1', name: 'Jane Doe', email: 'jane@example.com', org: 'Acme' },
        { uid: 'c2', name: 'Multi Mail', email: 'm1@x.test', emails: ['m1@x.test', 'm2@x.test'] }
      ]
    }
  }
  throw new Error('unhandled fetch ' + u)
}

beforeAll(() => {
  setFetch((input: string) =>
    Promise.resolve({
      ok: true,
      status: 200,
      json: async () => pickBody(String(input))
    }))
})

function makeTarget(): HTMLDivElement {
  const el = document.createElement('div')
  document.body.appendChild(el)
  return el
}

const targets: HTMLDivElement[] = []
beforeEach(() => {
  targets.forEach((t) => t.remove())
  targets.length = 0
})

describe('RecipientAutocomplete', () => {
  it('case 1: empty value -> no dropdown', async () => {
    const target = makeTarget()
    targets.push(target)
    const c = mountWith(RecipientAutocomplete, target, { value: '', placeholder: 'recipient@example.com' })
    await sleep(250)
    expect(target.querySelector('.suggestions')).toBeNull()
    unmount(c)
  })

  it('case 2: value "j" -> one suggestion row, aria-selected false, contains Jane', async () => {
    const target = makeTarget()
    targets.push(target)
    const c = mountWith(RecipientAutocomplete, target, { value: 'j', placeholder: 'recipient@example.com' })
    await sleep(250)
    const list = target.querySelector('.suggestions')
    expect(list).not.toBeNull()
    const rows = list!.querySelectorAll('.suggestion')
    expect(rows.length).toBe(1)
    expect(rows[0].getAttribute('aria-selected')).toBe('false')
    expect(rows[0].textContent).toContain('Jane')
    const input = target.querySelector('input.ra-input') as HTMLInputElement
    expect(input.value).toBe('j')
    unmount(c)
  })

  it('case 3: Enter on a highlighted suggestion commits the contact email', async () => {
    const target = makeTarget()
    targets.push(target)
    const c = mountWith(RecipientAutocomplete, target, { value: 'j', placeholder: 'recipient@example.com' })
    await sleep(250)
    const input = target.querySelector('input.ra-input') as HTMLInputElement
    expect(input).not.toBeNull()
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
    await sleep(30)
    expect(input.value).toContain('jane@example.com')
    expect(target.querySelector('.suggestions')).toBeNull()
    expect(input.value).toBe('jane@example.com')
    unmount(c)
  })

  it('case 4: Enter with raw text and no suggestion keeps the raw value', async () => {
    const target = makeTarget()
    targets.push(target)
    const c = mountWith(RecipientAutocomplete, target, { value: 'noone@nowhere.test', placeholder: 'recipient@example.com' })
    await sleep(250)
    const input = target.querySelector('input.ra-input') as HTMLInputElement
    expect(input).not.toBeNull()
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
    await sleep(30)
    expect(input.value).toBe('noone@nowhere.test')
    expect(target.querySelector('.suggestions')).toBeNull()
    unmount(c)
  })

  it('case 5: parent writes value from outside -> dropdown appears (Fix 2 $effect)', async () => {
    const target = makeTarget()
    targets.push(target)
    const c = mountWith<Record<string, never>, { setValue(v: string): void }>(ParentWrapper, target, {})
    await sleep(300)
    expect(target.querySelector('.suggestions')).toBeNull()
    ;c.setValue('j')
    await sleep(350)
    const list = target.querySelector('.suggestions')
    expect(list).not.toBeNull()
    expect(list!.querySelectorAll('.suggestion').length).toBe(1)
    unmount(c)
  })

  it('a card with two addresses gives two suggestions (keyed by address, no duplicate-key error)', async () => {
    const target = makeTarget()
    targets.push(target)
    const c = mountWith(RecipientAutocomplete, target, { value: 'multi' })
    await sleep(300)
    const rows = Array.from(target.querySelectorAll('.suggestion .sug-email')).map((e) => e.textContent)
    expect(rows).toEqual(['m1@x.test', 'm2@x.test'])
    unmount(c)
  })

  it('case 6: "," after a recipient with a display name keeps the name', async () => {
    const target = makeTarget()
    targets.push(target)
    const c = mountWith(RecipientAutocomplete, target, { value: 'Bob Builder <bob@x.test>, Anna Älter <anna@x.test>', placeholder: '' })
    await sleep(250)
    const input = target.querySelector('input.ra-input') as HTMLInputElement
    input.dispatchEvent(new KeyboardEvent('keydown', { key: ',', bubbles: true, cancelable: true }))
    await sleep(30)
    expect(input.value).toBe('Bob Builder <bob@x.test>, Anna Älter <anna@x.test>')
    unmount(c)
  })

  it('case 7: "," inside a quoted display name is not a separator', async () => {
    const target = makeTarget()
    targets.push(target)
    const c = mountWith(RecipientAutocomplete, target, { value: 'a@x.test, "Doe', placeholder: '' })
    await sleep(250)
    const input = target.querySelector('input.ra-input') as HTMLInputElement
    input.dispatchEvent(new KeyboardEvent('keydown', { key: ',', bubbles: true, cancelable: true }))
    await sleep(30)
    expect(input.value).toBe('a@x.test, "Doe')
    unmount(c)
  })

  async function open(value: string) {
    const target = makeTarget()
    targets.push(target)
    const c = mountWith(RecipientAutocomplete, target, { value })
    await sleep(300)
    const input = target.querySelector('input.ra-input') as HTMLInputElement
    const press = async (key: string) => {
      const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      input.dispatchEvent(e)
      await sleep(0)
      return e
    }
    return { c, target, input, press }
  }

  it.each(['Enter', 'Tab', ','])('a complete typed address is not replaced by a longer contact on %j', async (key) => {
    const { c, input, press } = await open('1@x.test')
    await press(key)
    expect(input.value).toBe('1@x.test')
    unmount(c)
  })

  it('Tab with a complete address and nothing chosen lets the focus move on', async () => {
    const { c, target, press } = await open('1@x.test')
    const e = await press('Tab')
    expect(e.defaultPrevented).toBe(false)
    expect(target.querySelector('.suggestions')).toBeNull()
    unmount(c)
  })

  it('a suggestion chosen with the arrow keys still wins over a complete address', async () => {
    const { c, input, press } = await open('1@x.test')
    await press('ArrowDown')
    await press('Enter')
    expect(input.value).toBe('m1@x.test')
    unmount(c)
  })

  it('Enter inside the debounce does not commit a suggestion of the previous text', async () => {
    const { c, input, press } = await open('multi')
    input.value = 'jane'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await sleep(10)
    await press('Enter')
    expect(input.value).toBe('jane@example.com')
    unmount(c)
  })

  it('arrowing through the list scrolls the chosen row into view', async () => {
    const seen: (string | null)[] = []
    Element.prototype.scrollIntoView = function (this: Element, arg?: unknown) {
      expect(arg).toEqual({ block: 'nearest' })
      seen.push(this.querySelector('.sug-email')!.textContent)
    }
    const { c, press } = await open('multi')
    await press('ArrowDown')
    await press('ArrowDown')
    await press('ArrowUp')
    expect(seen).toEqual(['m1@x.test', 'm2@x.test', 'm1@x.test'])
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
    unmount(c)
  })
})
