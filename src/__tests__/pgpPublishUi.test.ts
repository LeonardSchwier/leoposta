import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { unmount, flushSync } from 'svelte'
import PgpPublish from '../components/PgpPublish.svelte'
import PgpRecovery from '../components/PgpRecovery.svelte'
import PgpRestore from '../components/PgpRestore.svelte'
import type { PgpOwnKey } from '../lib/pgp'
import { mountWith, jsonResponse } from './helpers'

const FP = 'CEB32A4FA4E74B90AAAAAAAAAAAAAAAAAAAAAAAA'
const key: PgpOwnKey = { fingerprint: FP, keyIds: ['CEB32A4FA4E74B90'], userIds: [{ name: 'Erika Muster', email: 'erika@example.test' }], hasPassphrase: true, unlocked: true, isDefault: true }
const PHRASE = 'ybnd-rfg8-ejkm-cpqx-ot1u-wisz-a345-h769'

interface Call { url: string, method: string, body: Record<string, unknown> | undefined, account: string | undefined }
let calls: Call[] = []
let exists = false

beforeEach(() => {
  calls = []
  exists = false
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined
    calls.push({ url, method: init.method || 'GET', body, account: (init.headers as Record<string, string> | undefined)?.['x-account'] })
    if (url.endsWith('/wkd')) return jsonResponse(200, { entries: [{ address: 'erika@example.test', name: 'abc', advanced: 'https://openpgpkey.example.test/.well-known/openpgpkey/example.test/hu/abc', direct: 'https://example.test/.well-known/openpgpkey/hu/abc', advancedPolicy: 'https://openpgpkey.example.test/.well-known/openpgpkey/example.test/policy', directPolicy: 'https://example.test/.well-known/openpgpkey/policy' }] })
    if (url.endsWith('/publish')) return jsonResponse(200, { token: 'tok', status: { 'erika@example.test': 'unpublished' } })
    if (url.endsWith('/publish/verify')) return jsonResponse(200, { status: { 'erika@example.test': 'pending' } })
    if (url.endsWith('/recovery')) return jsonResponse(200, { phrase: PHRASE, file: 'encrypted file' })
    if (url.endsWith('/pgp/restore')) {
      return jsonResponse(200, exists && body?.replace !== true ? { restored: false, exists: FP } : { restored: true })
    }
    return jsonResponse(404, {})
  }) as typeof fetch
})
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks() })

function mountIt(component: unknown, props: Record<string, unknown>) {
  const target = document.createElement('div')
  document.body.appendChild(target)
  return { c: mountWith(component, target, props), target }
}
const button = (root: ParentNode, name: RegExp) =>
  Array.from(root.querySelectorAll('button')).find((b) => name.test(b.textContent || '')) as HTMLButtonElement
const type = (root: ParentNode, label: string, value: string) => {
  const named = Array.from(root.querySelectorAll('label')).find((l) => l.textContent === label) as HTMLLabelElement
  const input = root.querySelector(`#${named.htmlFor}`) as HTMLInputElement
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
}
const posts = () => calls.filter((c) => c.method === 'POST')

describe('publishing a key', () => {
  it('sends nothing until the question that names what becomes public is answered with yes', async () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const { c, target } = mountIt(PgpPublish, { ownKey: key, account: 'erika@example.test' })
    await vi.waitFor(() => expect(target.textContent).toContain('/.well-known/openpgpkey/hu/abc'))
    button(target, /^Upload public key/).click()
    expect(ask.mock.calls[0][0]).toContain('erika@example.test')
    expect(ask.mock.calls[0][0]).toContain('cannot be fully undone')
    for (const part of ['Everything in the public key is sent', 'comments', 'photo', 'certifications']) expect(ask.mock.calls[0][0]).toContain(part)
    expect(posts()).toEqual([])

    ask.mockReturnValue(true)
    button(target, /^Upload public key/).click()
    await vi.waitFor(() => expect(button(target, /^Send confirmation mail/)).toBeTruthy())
    expect(posts()[0].body).toEqual({ confirm: true })

    ask.mockReturnValue(false)
    button(target, /^Send confirmation mail/).click()
    expect(posts()).toHaveLength(1)
    ask.mockReturnValue(true)
    button(target, /^Send confirmation mail/).click()
    await vi.waitFor(() => expect(target.textContent).toContain('open the link in the mail'))
    expect(posts()[1].body).toEqual({ confirm: true, token: 'tok', addresses: ['erika@example.test'] })
    unmount(c)
  })
})

describe('the recovery file', () => {
  it('shows the phrase once and forgets it on Done', async () => {
    const { c, target } = mountIt(PgpRecovery, { ownKey: key, account: 'erika@example.test' })
    type(target, 'Passphrase of this key', 'lange Passphrase')
    button(target, /^Create recovery file/).click()
    await vi.waitFor(() => expect(target.textContent).toContain(PHRASE))
    expect(button(target, /^Save recovery file/)).toBeTruthy()
    button(target, /^Done/).click()
    flushSync()
    expect(target.textContent).not.toContain(PHRASE)
    unmount(c)
  })

  it('replaces an existing key only after a yes', async () => {
    exists = true
    const restored = vi.fn()
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const { c, target } = mountIt(PgpRestore, { account: 'erika@example.test', onRestored: restored })
    button(target, /^Restore from a recovery file/).click()
    flushSync()
    const picker = target.querySelector('input[type="file"]') as HTMLInputElement
    Object.defineProperty(picker, 'files', { value: [{ size: 14, text: async () => 'encrypted file' }] })
    picker.dispatchEvent(new Event('change', { bubbles: true }))
    type(target, 'Recovery phrase', PHRASE)
    type(target, 'Passphrase for the restored key', 'neue Passphrase')
    type(target, 'Repeat the passphrase for the restored key', 'neue Passphrase')
    button(target, /^Restore key/).click()
    await vi.waitFor(() => expect(ask).toHaveBeenCalled())
    expect(ask.mock.calls[0][0]).toContain('added to the stored key since the file was made are lost')
    expect(posts()).toHaveLength(1)
    expect(restored).not.toHaveBeenCalled()

    ask.mockReturnValue(true)
    await vi.waitFor(() => expect(button(target, /^Restore key/).disabled).toBe(false))
    button(target, /^Restore key/).click()
    await vi.waitFor(() => expect(restored).toHaveBeenCalled())
    expect(posts().at(-1)?.body?.replace).toBe(true)
    unmount(c)
  })

  it('restores into the account it was started for, also when another is chosen meanwhile', async () => {
    exists = true
    const props = { account: 'erika@example.test', onRestored: vi.fn() }
    vi.spyOn(window, 'confirm').mockImplementation(() => { props.account = 'third@example.test'; return true })
    const { c, target } = mountIt(PgpRestore, props)
    button(target, /^Restore from a recovery file/).click()
    flushSync()
    const picker = target.querySelector('input[type="file"]') as HTMLInputElement
    Object.defineProperty(picker, 'files', { value: [{ size: 200_000, text: async () => { props.account = 'other@example.test'; return 'encrypted file' } }] })
    picker.dispatchEvent(new Event('change', { bubbles: true }))
    type(target, 'Recovery phrase', PHRASE)
    type(target, 'Passphrase for the restored key', 'neue Passphrase')
    type(target, 'Repeat the passphrase for the restored key', 'neue Passphrase')
    button(target, /^Restore key/).click()
    await vi.waitFor(() => expect(props.onRestored).toHaveBeenCalled())
    expect(posts().map((p) => p.account)).toEqual(['erika@example.test', 'erika@example.test'])
    unmount(c)
  })
})
