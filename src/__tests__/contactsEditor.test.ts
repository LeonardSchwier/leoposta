import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { unmount, flushSync } from 'svelte'
import Contacts from '../components/Contacts.svelte'
import { setFetch, mountWith, jsonResponse } from './helpers'

const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms)
let target: HTMLDivElement
let puts: string[] = []
let slowA: (() => void) | null = null

beforeEach(() => {
  vi.useFakeTimers()
  puts = []
  slowA = null
  target = document.createElement('div')
  document.body.appendChild(target)
  setFetch(async (input, init) => {
    const url = String(input)
    if (url.includes('/contacts/calendars')) return jsonResponse(200, { configured: true, addressBooks: [{ uri: 'a', name: 'A' }, { uri: 'b', name: 'B' }] })
    if (url.includes('/defaults')) return jsonResponse(200, { addressBook: '' })
    if (url.includes('/contacts/import')) return jsonResponse(200, { imported: 1, total: 3, failed: [{ uid: '', error: 'card #2: too large' }, { uid: '', error: 'card #3: no VERSION' }] })
    if (url.includes('/contacts?book=a')) {
      if (url.includes('q=slow')) await new Promise<void>((r) => { slowA = r })
      return jsonResponse(200, { contacts: url.includes('q=nobody') ? [] : [{ uid: 'c1', name: 'In Book A', email: 'a@example.test' }] })
    }
    if (url.includes('/contacts?book=b')) return jsonResponse(200, { contacts: [{ uid: 'c2', name: 'In Book B', email: 'b@example.test' }] })
    if (init?.method === 'PUT') { puts.push(String(init.body)); return jsonResponse(200, { success: true }) }
    return jsonResponse(404, {})
  })
})
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = '' })

async function open(showToast: (m: string) => void = () => {}) {
  const c = mountWith(Contacts, target, { showToast })
  await sleep(50)
  flushSync()
  return c
}
const byText = (text: string) => Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as HTMLButtonElement
const search = async (value: string) => {
  const box = target.querySelector('input[type=search]') as HTMLInputElement
  box.value = value
  box.dispatchEvent(new Event('input', { bubbles: true }))
  await sleep(300)
  flushSync()
}

describe('Contacts', () => {
  it('a late answer for one book does not replace the contacts of the book chosen since', async () => {
    const c = await open()
    await search('slow')
    byText('B').click()
    await sleep(50)
    slowA!()
    await sleep(50)
    flushSync()
    expect(target.textContent).toContain('In Book B')
    expect(target.textContent).not.toContain('In Book A')
    await unmount(c)
  })

  it('a search without matches says so instead of "no contacts here yet"', async () => {
    const c = await open()
    await search('nobody')
    expect(target.querySelector('.hint')?.textContent).toBe('No contacts match "nobody".')
    await unmount(c)
  })

  it('the editor takes the focus, keeps Tab inside, saves on Enter and gives the focus back', async () => {
    const c = await open()
    const opener = byText('+ New contact')
    opener.focus()
    opener.click()
    await sleep(20)
    flushSync()
    const dialog = target.querySelector('[role=dialog]') as HTMLElement
    const inputs = dialog.querySelectorAll('input')
    expect(document.activeElement).toBe(inputs[0])
    const create = byText('Create')
    create.focus()
    create.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(create)
    inputs[0].value = 'Erika Muster'
    inputs[0].dispatchEvent(new Event('input', { bubbles: true }))
    const form = inputs[0].closest('form')
    expect(form, 'Enter in a field submits a form').not.toBeNull()
    expect(create.type).toBe('submit')
    form!.requestSubmit()
    form!.requestSubmit()
    await sleep(50)
    flushSync()
    expect(puts).toHaveLength(1)
    expect(puts[0]).toContain('Erika Muster')
    expect(target.querySelector('[role=dialog]')).toBeNull()
    expect(document.activeElement).toBe(opener)
    await unmount(c)
  })

  it('the .vcf input can be reached with the keyboard and rejected cards are named', async () => {
    const toasts: string[] = []
    const c = await open((m) => toasts.push(m))
    const file = target.querySelector('input[type=file]') as HTMLInputElement
    expect(getComputedStyle(file).display).not.toBe('none')
    Object.defineProperty(file, 'files', { value: [new File(['BEGIN:VCARD'], 'a.vcf')] })
    vi.useRealTimers()
    file.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => expect(toasts).toEqual(['Imported 1 of 3 contact(s), 2 rejected: card #2: too large']))
    await unmount(c)
  })
})
