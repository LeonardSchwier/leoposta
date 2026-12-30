import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { unmount, flushSync } from 'svelte'
import Settings from '../components/Settings.svelte'
import { setAccounts, setActiveAccount } from '../store'
import type { MailAccount } from '../store'
import { setFetch, mountWith, jsonResponse } from './helpers'
import { offlineStatus, type OfflineStatus } from '../lib/offlineStatus'

const account = (patch: Partial<MailAccount>): MailAccount => ({
  id: 'one', name: 'One', email: 'one@example.test', imapHost: 'imap.example.test', imapPort: 993, imapTls: true, imapUser: 'one@example.test',
  smtpHost: 'smtp.example.test', smtpPort: 465, smtpTls: true, smtpUser: 'one@example.test', davUrl: '', davUser: '',
  signature: { enabled: true, text: 'Regards, One', position: 'after_quote' }, ...patch
} as MailAccount)

let accounts: MailAccount[] = []
let puts: { url: string, body: Record<string, unknown> }[] = []
let rulesAnswer: () => Response
let target: HTMLDivElement

const offline = {
  accounts: [{ email: 'one@example.test', state: 'idle', paused: null, scope: { scope: 'all', skip: [] }, available: ['INBOX', 'Archive'], folders: 1, messages: 0, bodies: 0, bytes: 0, failed: [], done: true, error: '', messageLimit: 1, dav: { state: 'off', calendars: 0, events: 0, books: 0, contacts: 0, failed: [], error: '' }, usage: { mail: 0, index: 0, dav: 0, total: 0, estimate: 0, tooLarge: 0, folders: [] }, changes: { pending: 0, failed: 0, failedList: [] } }]
}

beforeEach(() => {
  vi.useFakeTimers()
  accounts = [account({})]
  puts = []
  rulesAnswer = () => jsonResponse(200, { rules: [] })
  setAccounts(accounts)
  setActiveAccount('one')
  target = document.createElement('div')
  document.body.appendChild(target)
  setFetch(async (input, init) => {
    const url = String(input)
    const method = init?.method || 'GET'
    if (method !== 'GET') puts.push({ url, body: init?.body ? JSON.parse(init.body) : {} })
    if (url.includes('/api/rules')) return method === 'GET' ? rulesAnswer() : jsonResponse(200, { success: true })
    if (url.includes('/api/accounts/') && method === 'DELETE') { accounts = []; return jsonResponse(200, { success: true }) }
    if (url.includes('/api/accounts')) return jsonResponse(200, method === 'GET' ? accounts : { success: true, id: 'two' })
    if (url.includes('/api/preferences') && method === 'PUT') return jsonResponse(500, { error: 'disk full' })
    if (url.includes('/api/offline/scope')) return jsonResponse(500, { error: 'disk full' })
    if (url.includes('/api/pgp/gnupg')) return method === 'GET' ? jsonResponse(200, { available: true, enabled: false, keys: [] }) : jsonResponse(500, {})
    return jsonResponse(404, {})
  })
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); document.body.innerHTML = '' })

async function settle() {
  await vi.advanceTimersByTimeAsync(50)
  flushSync()
}
async function open(initialPage?: string) {
  const c = mountWith(Settings, target, { onClose: () => {}, ...(initialPage ? { initialPage } : {}) })
  await settle()
  return c
}
const q = <T extends Element = HTMLElement>(sel: string) => target.querySelector(sel) as unknown as T
const byText = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as HTMLButtonElement
async function type(sel: string, value: string) {
  const el = q<HTMLInputElement>(sel)
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
}
async function choose(el: HTMLSelectElement, value: string) {
  el.value = value
  el.dispatchEvent(new Event('change', { bubbles: true }))
  await settle()
}

describe('Preferences: accounts', () => {
  it('"+ New account" after an edit starts with an empty signature', async () => {
    const c = await open()
    q<HTMLButtonElement>('button[aria-label="Edit one@example.test"]').click()
    await settle()
    expect(q<HTMLTextAreaElement>('#sig-text').value).toBe('Regards, One')
    byText('+ New account').click()
    await settle()
    expect([q<HTMLInputElement>('input[aria-label="Append signature"]').checked, q<HTMLTextAreaElement>('#sig-text').value, q<HTMLSelectElement>('#sig-pos').value]).toEqual([false, '', 'standard'])
    await unmount(c)
  })

  it('removing the account being edited closes its edit form', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const c = await open()
    q<HTMLButtonElement>('button[aria-label="Edit one@example.test"]').click()
    await settle()
    q<HTMLButtonElement>('button[aria-label="Remove one@example.test"]').click()
    await settle()
    expect(q<HTMLInputElement>('#acct-email').value).toBe('')
    expect(target.textContent).toContain('Add account')
    await unmount(c)
  })

  it('an unencrypted calendar server is saved only after a question, once per server', async () => {
    const c = await open()
    const edit = async () => { q<HTMLButtonElement>('button[aria-label="Edit one@example.test"]').click(); await settle() }
    const press = async (text: string) => { byText(text).click(); await settle() }
    await edit()
    const saveLabel = q<HTMLButtonElement>('.modal-footer .btn-primary').textContent!.trim()
    await type('#dav-url', 'http://nas.example.test/')
    expect(q('#dav-plain').textContent).toContain('Not encrypted')
    await press(saveLabel)
    expect(puts).toHaveLength(0)
    await press('Cancel')
    expect(puts).toHaveLength(0)
    await press(saveLabel)
    accounts = [account({ davUrl: 'http://nas.example.test/', davPlainOk: 'http://nas.example.test' })]
    await press('Save Anyway')
    expect(puts).toHaveLength(1)
    expect(puts[0].body.davPlainOk).toBe('http://nas.example.test')
    await edit()
    await press(saveLabel)
    expect(puts).toHaveLength(2)
    await edit()
    await type('#dav-url', 'http://other.example.test/')
    await press(saveLabel)
    expect(puts).toHaveLength(2)
    await unmount(c)
  })
})

describe('Preferences: rules', () => {
  it('keeps unsaved rule changes when revisiting Rules', async () => {
    const c = await open('rules')
    byText('+ Add rule').click()
    await settle()
    await type('.rule-cond input', 'erika@example.test')
    q<HTMLButtonElement>('#prefs-tab-general').click()
    await settle()
    q<HTMLButtonElement>('#prefs-tab-rules').click()
    await settle()
    expect(q<HTMLInputElement>('.rule-cond input')?.value).toBe('erika@example.test')
    await unmount(c)
  })

  it('a failed load is shown and Save cannot replace the stored rules with nothing', async () => {
    rulesAnswer = () => jsonResponse(500, { error: 'rules.json is locked' })
    const c = await open()
    q<HTMLButtonElement>('#prefs-tab-rules').click()
    await settle()
    expect(target.textContent).toContain('rules.json is locked')
    expect(byText('Save rules').disabled).toBe(true)
    rulesAnswer = () => jsonResponse(200, { rules: [] })
    q<HTMLButtonElement>('#prefs-tab-rules').click()
    await settle()
    expect(byText('Save rules').disabled).toBe(false)
    expect(target.textContent).not.toContain('rules.json is locked')
    await unmount(c)
  })

  it('opening directly on Rules loads them', async () => {
    rulesAnswer = () => jsonResponse(200, { rules: [{ enabled: true, conditions: [{ field: 'from', operator: 'contains', value: 'erika' }], action: { type: 'flag' } }] })
    const c = await open('rules')
    expect(q<HTMLInputElement>('input[aria-label="Condition value"]').value).toBe('erika')
    await unmount(c)
  })

  it('changing the action type forgets the old value', async () => {
    rulesAnswer = () => jsonResponse(200, { rules: [{ enabled: true, conditions: [{ field: 'from', operator: 'contains', value: 'erika' }], action: { type: 'label', value: 'Work' } }] })
    const c = await open('rules')
    await choose(q<HTMLSelectElement>('select[aria-label="Rule action"]'), 'move')
    byText('Save rules').click()
    await settle()
    expect(target.textContent).toContain('choose the folder to move to')
    expect(puts).toEqual([])
    await unmount(c)
  })

  it('a rule with an empty value is not saved', async () => {
    const c = await open('rules')
    byText('+ Add rule').click()
    await settle()
    byText('Save rules').click()
    await settle()
    expect(target.textContent).toContain('enter a value for every condition')
    expect(puts).toEqual([])
    await type('input[aria-label="Condition value"]', 'erika')
    byText('Save rules').click()
    await settle()
    expect(puts).toHaveLength(1)
    await unmount(c)
  })
})

describe('Preferences: a failed save puts the control back', () => {
  it('Undo Send', async () => {
    const c = await open('general')
    const select = q<HTMLSelectElement>('#set-undo-send')
    const before = select.value
    await choose(select, '5')
    expect(target.textContent).toContain('disk full')
    expect(select.value).toBe(before)
    await unmount(c)
  })

  it('offline scope and folder choice', async () => {
    offlineStatus.set(offline as unknown as OfflineStatus)
    const c = await open('offline')
    const select = q<HTMLSelectElement>('#offline-scope-0')
    await choose(select, '3m')
    expect(target.textContent).toContain('disk full')
    expect(select.value).toBe('all')
    const box = q<HTMLInputElement>('#offline-folder-0-1')
    box.click()
    await settle()
    expect(box.checked).toBe(true)
    await unmount(c)
  })

  it('the GnuPG checkbox', async () => {
    const c = await open()
    const box = q<HTMLInputElement>('[data-testid="pgp-gnupg"] input[type=checkbox]')
    box.click()
    await settle()
    expect(target.textContent).toContain('Saving the GnuPG setting failed')
    expect(box.checked).toBe(false)
    await unmount(c)
  })
})

it('replacing the email in a single event drops the old domain lookup', async () => {
  const component = await open()
  setFetch(async () => jsonResponse(200, { settings: {
    imap: { host: 'in.example.test', port: 993, tls: true },
    smtp: { host: 'out.example.test', port: 465, tls: true },
    username: 'one@example.test', source: 'mx', elsewhere: []
  } }))
  await type('#acct-email', 'one@example.test')
  byText('Look Up Server Settings').click()
  await settle()
  expect(q<HTMLInputElement>('#imap-host').value).toBe('in.example.test')
  await type('#acct-email', 'one@another.test')
  expect(q<HTMLInputElement>('#imap-host').value).toBe('imap.example.com')
  await unmount(component)
})

it('imports folder choices under the local spelling and keeps edited destinations visible', async () => {
  const component = await open('general')
  setFetch(async (input, init) => {
    const url = String(input)
    if (init?.method === 'PUT') puts.push({ url, body: JSON.parse(String(init.body)) })
    if (url.includes('/smime')) return jsonResponse(404, {})
    if (url.includes('/api/accounts')) return jsonResponse(200, accounts)
    if (url.includes('/new-mail/settings')) return jsonResponse(200, { enabled: true, folders: { 'one@example.test': ['Sent'] } })
    if (url.includes('/rules')) return jsonResponse(200, { rules: [] })
    return jsonResponse(200, {})
  })
  const file = {
    format: 'leoposta-settings', version: 1,
    notifications: { enabled: true, folders: { 'ONE@example.test': ['Archive'] } },
    accounts: [{ email: 'ONE@example.test', aliases: [], catchAll: '' }, { email: 'two@example.test', imapHost: 'imap.example.test', smtpHost: 'smtp.example.test' }]
  }
  const input = q<HTMLInputElement>('input[aria-label="Import Settings"]')
  Object.defineProperty(input, 'files', { value: [{ size: 300, text: async () => JSON.stringify(file) }] })
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await settle()
  byText('Import').click()
  await settle()
  const restored = puts.find((p) => p.url.includes('/new-mail/settings'))
  const update = puts.find((p) => p.url.includes('/accounts/'))
  byText('Set Up').click()
  await settle()
  await type('#acct-email', 'one@another.test')
  expect(target.textContent).toContain('Outside your mail domain: imap.example.test')
  expect(restored?.body.folders).toEqual({ 'one@example.test': ['Archive'] })
  expect(update?.url).toContain('one%40example.test')
  expect(update?.body).toMatchObject({ aliases: [], catchAll: '' })
  await unmount(component)
})
