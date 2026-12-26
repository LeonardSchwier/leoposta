import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { flushSync, unmount } from 'svelte'
import AddContactDialog from '../components/AddContactDialog.svelte'
import { setFetch, mountWith, jsonResponse, type TestInit } from './helpers'

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => queueMicrotask(() => r(null))); flushSync() }

const people = [
  { role: 'From', email: 'erika@example.test', name: 'Erika Muster' },
  { role: 'To', email: 'ben@example.test', name: '' },
]

let target: HTMLDivElement
let component: Record<string, never>
let saved: { book: string, vcf: string }[]
let books: { href: string, displayname: string }[]
let cards: Record<string, string[]>
let reply: { status: number, body: unknown }
let checkFails: boolean
let hold: Promise<void> | null
let holdCheck: Promise<void> | null
let closed: number
let serverConfigured: boolean

beforeEach(() => {
  saved = []
  books = [{ href: '/a/', displayname: 'People' }, { href: '/b/', displayname: 'Work' }]
  cards = {}
  reply = { status: 200, body: { success: true } }
  checkFails = false
  hold = null
  holdCheck = null
  closed = 0
  serverConfigured = false
  setFetch(async (input: string, init?: TestInit) => {
    const url = new URL(String(input), 'http://x')
    if (url.pathname.endsWith('/contacts/calendars')) return jsonResponse(200, { configured: serverConfigured || books.length > 0, addressBooks: books })
    if (url.pathname.endsWith('/defaults')) return jsonResponse(200, { calendar: '', addressBook: '/b/' })
    if (url.pathname.endsWith('/contacts')) {
      await holdCheck
      if (checkFails) return jsonResponse(502, { error: 'server down' })
      const emails = cards[url.searchParams.get('book') ?? ''] ?? []
      return jsonResponse(200, { contacts: emails.map((e) => ({ uid: e, name: e, emails: [e], phones: [] })) })
    }
    if (url.pathname.endsWith('/contact') && init?.method === 'PUT') {
      await hold
      saved.push(JSON.parse(init.body ?? '{}'))
      return jsonResponse(reply.status, reply.body)
    }
    return jsonResponse(404, {})
  })
  target = document.createElement('div')
  document.body.appendChild(target)
})

afterEach(() => { unmount(component); target.remove() })

const open = async () => { component = mountWith(AddContactDialog, target, { people, onClose: () => { closed++ } }); await settle() }
const field = <T extends HTMLElement>(label: string) => target.querySelector<T>(`[aria-label="${label}"]`)!
const button = (name: string) => [...target.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)
const submit = async () => { target.querySelector('form')!.requestSubmit(); await settle() }
const type = async (el: HTMLInputElement, value: string) => { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); await settle() }
const choose = async (el: HTMLSelectElement, value: string) => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); await settle() }

describe('AddContactDialog', () => {
  it('saves the sender to the default address book and says so', async () => {
    await open()
    expect(field<HTMLInputElement>('Name').value).toBe('Erika Muster')
    expect(field<HTMLSelectElement>('Address book').value).toBe('/b/')
    await submit()
    expect(saved).toHaveLength(1)
    expect(saved[0].book).toBe('/b/')
    expect(saved[0].vcf).toContain('FN:Erika Muster')
    expect(saved[0].vcf).toContain('erika@example.test')
    expect(target.textContent).toContain('Added Erika Muster to Work.')
  })

  it('asks for a name before saving a recipient', async () => {
    await open()
    await choose(field<HTMLSelectElement>('Person'), 'ben@example.test')
    expect(field<HTMLInputElement>('Name').value).toBe('')
    await submit()
    expect(saved).toHaveLength(0)
    expect(target.querySelector('[role="alert"]')?.textContent).toContain('name')
    await type(field<HTMLInputElement>('Name'), 'Ben Example')
    await submit()
    expect(saved[0].vcf).toContain('ben@example.test')
  })

  it('names the book that already has the address', async () => {
    cards = { '/a/': ['Erika@Example.test'] }
    await open()
    expect(target.textContent).toContain('Already in People.')
    expect(button('Add Anyway')).toBeDefined()
  })

  it('reports a failed duplicate check and still saves', async () => {
    checkFails = true
    await open()
    expect(target.textContent).toContain('Could not check')
    await submit()
    expect(saved).toHaveLength(1)
  })

  it('saves once on a double click and keeps the form after a failure', async () => {
    let release = () => {}
    hold = new Promise((r) => { release = r })
    reply = { status: 502, body: { error: 'the server refused' } }
    await open()
    target.querySelector('form')!.requestSubmit()
    target.querySelector('form')!.requestSubmit()
    release()
    await settle()
    expect(saved).toHaveLength(1)
    expect(target.querySelector('[role="alert"]')?.textContent).toContain('the server refused')
    expect(field<HTMLInputElement>('Name').value).toBe('Erika Muster')
  })

  it('says when an offline save is queued', async () => {
    reply = { status: 200, body: { success: true, queued: true } }
    await open()
    await submit()
    expect(target.textContent).not.toContain('Added Erika Muster')
    expect(target.querySelector('[role="status"]')?.textContent?.length).toBeGreaterThan(0)
  })

  it('offers no form without an address book', async () => {
    books = []
    await open()
    expect(target.querySelector('form')).toBeNull()
    expect(target.textContent).toContain('No address book')
  })

  it('does not offer to add until the duplicate check has finished', async () => {
    cards = { '/a/': ['erika@example.test'] }
    let release = () => {}
    holdCheck = new Promise((r) => { release = r })
    await open()
    expect(button('Add')!.disabled).toBe(true)
    await submit()
    expect(saved).toHaveLength(0)
    release()
    await settle()
    expect(button('Add Anyway')!.disabled).toBe(false)
  })

  it('moves the focus to Done after saving', async () => {
    await open()
    await submit()
    expect(document.activeElement).toBe(button('Done'))
  })

  it('stays open while saving', async () => {
    let release = () => {}
    hold = new Promise((r) => { release = r })
    await open()
    await submit()
    expect(button('Cancel')!.disabled).toBe(true)
    field('Close').click()
    expect(closed).toBe(0)
    release()
    await settle()
    field('Close').click()
    expect(closed).toBe(1)
  })

  it('retries a failed save with the same uid, so no second card can appear', async () => {
    reply = { status: 502, body: { error: 'lost' } }
    await open()
    await submit()
    await submit()
    const uid = (v: string) => /^UID:(.*)$/m.exec(v)![1]
    expect(uid(saved[1].vcf)).toBe(uid(saved[0].vcf))
    await choose(field<HTMLSelectElement>('Person'), 'ben@example.test')
    await type(field<HTMLInputElement>('Name'), 'Ben')
    await submit()
    expect(uid(saved[2].vcf)).not.toBe(uid(saved[0].vcf))
  })

  it('tells a server without address books apart from a missing server', async () => {
    books = []
    serverConfigured = true
    await open()
    expect(target.textContent).toContain('server has no address book')
    expect(target.textContent).not.toContain('Add a CardDAV server')
  })
})
