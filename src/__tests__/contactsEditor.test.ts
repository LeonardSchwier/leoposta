import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { unmount, flushSync } from 'svelte'
import * as picture from '../lib/contactPhoto'
import { ContactsAPI } from '../api'
import MergeContacts from '../components/MergeContacts.svelte'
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

it('a cancelled picture conversion cannot update another editor', async () => {
  let complete!: (value: string) => void
  const convert = vi.spyOn(picture, 'contactPhoto').mockReturnValue(new Promise((resolve) => { complete = resolve }))
  const c = await open()
  byText('+ New contact').click()
  flushSync()
  const file = target.querySelector<HTMLInputElement>('input[accept="image/*"]')!
  Object.defineProperty(file, 'files', { value: [new File(['picture'], 'face.png')] })
  file.dispatchEvent(new Event('change', { bubbles: true }))
  flushSync()
  byText('Cancel').click()
  flushSync()
  byText('+ New contact').click()
  flushSync()
  expect(byText('Create').disabled).toBe(false)
  complete('data:image/jpeg;base64,AAAA')
  await sleep(20)
  flushSync()
  expect(target.querySelector('img.photo')).toBeNull()
  convert.mockRestore()
  await unmount(c)
})

const card = (uid: string, lines: string[]) => ({
  uid, href: uid + '.vcf', name: 'Erika', emails: ['erika@example.test'], phones: [],
  vcf: ['BEGIN:VCARD', 'VERSION:3.0', 'UID:' + uid, 'FN:Erika', ...lines, 'END:VCARD'].join('\r\n')
})

it.each([true, false])('rechecks references and describes pending deletions (listed: %s)', async (listed) => {
  const contacts = [card('one', ['ORG:Alpha', 'NOTE:first']), card('two', ['ORG:Beta'])]
  const fresh = listed ? contacts.concat(card('friends', ['KIND:gr\r\n oup', 'MEMBER:urn:uuid:two'])) : contacts
  vi.spyOn(ContactsAPI, 'contacts').mockResolvedValueOnce({ contacts }).mockResolvedValueOnce({ contacts: fresh })
  const save = vi.spyOn(ContactsAPI, 'saveContact').mockResolvedValue({ success: true })
  const remove = vi.spyOn(ContactsAPI, 'deleteContact').mockResolvedValue({ success: true, queued: true })
  const component = mountWith(MergeContacts, target, { book: 'people', onClose: () => {}, onChanged: () => {} })
  try {
    await sleep(50)
    flushSync()
    const preview = target.querySelector('.result')!.textContent
    target.querySelector<HTMLButtonElement>('.suggested')!.click()
    await sleep(50)
    flushSync()
    if (listed) {
      expect(save).not.toHaveBeenCalled()
      expect(remove).not.toHaveBeenCalled()
      expect(target.textContent).toContain('distribution list')
    } else {
      expect(target.textContent).toContain('1 deletion pending')
      expect(target.textContent).not.toContain('1 duplicate card deleted')
      expect(preview).toContain('Organization: Beta')
      expect(preview).toContain('Alpha')
    }
  } finally {
    await unmount(component)
    vi.restoreAllMocks()
  }
})

describe('contact write ownership', () => {
  async function edit() {
    const view = await open()
    target.querySelector<HTMLButtonElement>('.row-open')!.click()
    flushSync()
    const form = target.querySelector<HTMLFormElement>('form.editor')!
    const name = form.querySelector<HTMLInputElement>('input[type=text]')!
    name.value = 'Changed locally'
    name.dispatchEvent(new Event('input', { bubbles: true }))
    flushSync()
    return { view, form, name }
  }

  it('keeps the active save through Escape and repeated clicks and retires its row even if reloading fails', async () => {
    const { view, form, name } = await edit()
    let releaseWrite!: () => void
    let releaseRefresh!: () => void
    const writing = new Promise<void>(resolve => { releaseWrite = resolve })
    const refreshing = new Promise<void>(resolve => { releaseRefresh = resolve })
    let saves = 0
    let reads = 0
    setFetch(async (url, init) => {
      if (init?.method === 'PUT') {
        saves++
        await writing
        return jsonResponse(200, { success: true })
      }
      if (url.includes('/contacts/calendars')) return jsonResponse(200, { configured: true, addressBooks: [{ uri: 'a', name: 'A' }] })
      if (url.includes('/defaults')) return jsonResponse(200, { addressBook: '' })
      if (++reads === 1) {
        await refreshing
        return jsonResponse(503, { error: 'Refresh failed' })
      }
      return jsonResponse(200, { contacts: [{ uid: 'c1', name: 'Changed locally' }] })
    })
    const cancel = byText('Cancel')
    try {
      form.requestSubmit()
      await sleep(1)
      name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      flushSync()
      expect(form.isConnected).toBe(true)
      expect(cancel.disabled).toBe(true)
      expect(byText('Delete').disabled).toBe(true)
      expect(name.matches(':disabled')).toBe(true)
      name.focus()
      expect(document.activeElement).not.toBe(name)
      cancel.click()
      form.requestSubmit()
      await sleep(1)
      expect(saves).toBe(1)
      releaseWrite()
      await sleep(1)
      expect(reads).toBe(1)
      expect(target.querySelector('.row-open')).toBeNull()
      releaseRefresh()
      await sleep(1)
      expect(target.querySelector('[role=alert]')).not.toBeNull()
      expect(target.querySelector('.row-open')).toBeNull()
      byText('Retry').click()
      await sleep(1)
      expect(target.querySelector('.row-open')?.textContent).toContain('Changed locally')
    } finally {
      releaseWrite()
      releaseRefresh()
      await unmount(view)
    }
  })

  it('allows cancellation and keeps contact input after a rejected write', async () => {
    const { view, form, name } = await edit()
    setFetch(async () => jsonResponse(409, { error: 'Changed' }))
    form.requestSubmit()
    await sleep(1)
    expect(form.isConnected).toBe(true)
    expect(name.value).toBe('Changed locally')
    expect(byText('Save changes').disabled).toBe(false)
    expect(byText('Cancel').disabled).toBe(false)
    byText('Cancel').click()
    flushSync()
    expect(form.isConnected).toBe(false)
    await unmount(view)
  })
})
