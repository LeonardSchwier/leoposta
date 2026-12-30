import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import Compose from '../components/Compose.svelte'
import { clearCompose, setComposeTo, setComposeForward, setComposeOriginalMessage, setComposeReplyTo, type MailMessage } from '../store'

const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const SECRET = 'the safe opens with seven left turns'

const original: MailMessage = {
  id: '7', from: 'Erika Muster', fromAddress: 'erika@example.test', to: ['max@example.test'], subject: 'Secret',
  body: `Hello Max,\n${SECRET}\nErika`, date: '2026-11-01T09:00:00Z', flags: [], folder: 'INBOX', headers: {}, bodyLoaded: true,
  pgp: { encrypted: true, decrypted: true }
}

interface Sent { url: string, body: { body: string, bodyHtml?: string, pgp?: unknown, attachments?: { filename: string }[] } }
let sent: Sent[] = []
let target: HTMLDivElement
let compose: ReturnType<typeof mount> | null = null

function stub(message: MailMessage, missing: string[] = []) {
  sent = []
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url.includes('/api/pgp/status')) return ok({ hasPrivateKey: true, hasPublicKey: true, hasPassphrase: false, unlocked: false })
    if (url.includes('/api/pgp/lookup')) return ok({ found: [], missing })
    if (url.includes('/attachment/')) return new Response('decrypted file', { status: 200 })
    if (url.includes('/api/message/')) return ok(message)
    if (url.includes('/api/send') || url.includes('/api/drafts')) {
      sent.push({ url, body: JSON.parse(String(init.body)) })
      return ok({ success: true, folder: 'Drafts', uid: 1 })
    }
    if (url.includes('/api/account')) return ok({ connected: true, signature: { enabled: false, text: '' } })
    return new Response('{}', { status: 404 })
  }) as typeof fetch
}

beforeEach(() => {
  vi.useFakeTimers()
  clearCompose()
  target = document.createElement('div')
  document.body.appendChild(target)
})
afterEach(() => {
  if (compose) unmount(compose)
  compose = null
  target.remove()
  vi.useRealTimers()
})

async function open(patch: Partial<MailMessage> = {}, { forward = false, missing = [] as string[] } = {}) {
  const message = { ...original, ...patch }
  stub(message, missing)
  setComposeTo(['erika@example.test'])
  setComposeOriginalMessage(message)
  setComposeForward(forward)
  setComposeReplyTo(forward ? null : message.id)
  compose = mount(Compose, { target, props: { onClose: () => {} } })
  await sleep(100)
}
const encrypt = () => Array.from(target.querySelectorAll('label.pgp-toggle')).find((l) => l.textContent?.trim() === 'Encrypt')!.querySelector('input') as HTMLInputElement
const button = (label: string) => Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)
async function press(label: string) {
  const b = button(label)
  expect(b, `button ${label}`).toBeDefined()
  b!.click()
  await sleep(100)
}
const dialog = () => target.querySelector('.app-dialog')
const plain = () => target.querySelector('textarea#compose-body') as HTMLTextAreaElement
const rich = () => target.querySelector('div#compose-body') as HTMLDivElement
function type(value: string) {
  plain().value = value
  plain().dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
}
async function encryptOff() {
  encrypt().click()
  await sleep(10)
  expect(encrypt().checked).toBe(false)
}

describe('answering a decrypted mail', () => {
  it('turns Encrypt on for a reply and a forward, and only for a decrypted original', async () => {
    await open()
    expect(encrypt().checked).toBe(true)
    await press('Send')
    expect(dialog()).toBeNull()
    expect(sent).toHaveLength(1)
    expect(sent[0].body.pgp).toEqual({ sign: false, encrypt: true })
    unmount(compose!); compose = null
    clearCompose()
    await open({ pgp: undefined, bodyLoaded: false }, { forward: true })
    expect(encrypt().checked).toBe(false)
    unmount(compose!); compose = null
    clearCompose()
    stub(original)
    setComposeTo(['erika@example.test'])
    setComposeOriginalMessage({ ...original, pgp: undefined, body: '', bodyLoaded: false })
    setComposeForward(true)
    compose = mount(Compose, { target, props: { onClose: () => {} } })
    await sleep(100)
    expect(encrypt().checked, 'known only after the original is loaded').toBe(true)
  })

  it('asks before it sends the quote without encryption; closing the question sends nothing', async () => {
    await open()
    await encryptOff()
    await press('Send')
    expect(sent).toHaveLength(0)
    expect(dialog()?.textContent).toContain('decrypted')
    await press('Keep editing')
    expect(dialog()).toBeNull()
    expect(sent).toHaveLength(0)
    await press('Send')
    await press('Send unencrypted')
    expect(sent).toHaveLength(1)
    expect(sent[0].body.body).toContain(SECRET)
    expect(sent[0].body.pgp).toBeUndefined()
  })

  it('removes the quote and keeps what was written, also between the quoted lines', async () => {
    await open()
    await encryptOff()
    type(plain().value.replace(`> ${SECRET}`, `> ${SECRET}\nMy inline answer`).replace(/^/, 'Thanks!'))
    await press('Send')
    await press('Remove quote')
    expect(dialog()).toBeNull()
    expect(sent).toHaveLength(0)
    expect(plain().value).toContain('Thanks!')
    expect(plain().value).toContain('My inline answer')
    expect(plain().value).not.toContain('seven left turns')
    expect(plain().value).not.toContain('wrote:')
    await press('Send')
    expect(dialog()).toBeNull()
    expect(sent).toHaveLength(1)
  })

  it('dismisses the format menu while editing without closing compose', async () => {
    await open()
    plain().focus()
    target.querySelector<HTMLButtonElement>('[aria-label="Text size"]')!.click()
    flushSync()
    expect(target.querySelector('.choices')).toBeTruthy()
    plain().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    flushSync()
    expect(target.querySelector('.choices')).toBeNull()
    expect(target.querySelector('[role="alertdialog"]')).toBeNull()
  })

  it('removes the decrypted plaintext quote after converting to rich text', async () => {
    await open()
    await encryptOff()
    type('Thanks!' + plain().value)
    plain().setSelectionRange(0, 7)
    target.querySelector<HTMLButtonElement>('[aria-label="Bold"]')!.click()
    await sleep(10)
    expect(rich().textContent).toContain(SECRET)
    await press('Send')
    await press('Remove quote')
    expect(rich().textContent).toContain('Thanks!')
    expect(rich().textContent).not.toContain(SECRET)
    await press('Send')
    expect(sent).toHaveLength(1)
    expect(sent[0].body.body).toContain('Thanks!')
    expect(JSON.stringify(sent[0].body)).not.toContain(SECRET)
  })

  it('a formatted quote: asks, and removes it with an answer inside it kept', async () => {
    await open({ bodyHtml: `<p>Hello <b>Max</b></p><p>${SECRET}</p>` })
    await encryptOff()
    rich().querySelector('blockquote')!.insertAdjacentHTML('beforeend', '<p>My inline answer</p>')
    rich().insertAdjacentHTML('afterbegin', '<p>Thanks!</p>')
    rich().dispatchEvent(new Event('input', { bubbles: true }))
    flushSync()
    await press('Send')
    expect(sent).toHaveLength(0)
    await press('Remove quote')
    expect(rich().textContent).toContain('Thanks!')
    expect(rich().textContent).toContain('My inline answer')
    expect(rich().textContent).not.toContain('seven left turns')
    await press('Send')
    expect(sent).toHaveLength(1)
    expect(JSON.stringify(sent[0].body)).not.toContain('seven left turns')
  })

  it('does not ask when the user deleted the quote, and asks when a part of it was moved into the answer', async () => {
    await open()
    await encryptOff()
    type(`You wrote that ${SECRET.toUpperCase()}, really?`)
    await press('Send')
    expect(sent).toHaveLength(0)
    await press('Keep editing')
    type('Only my own words here.')
    await press('Send')
    expect(dialog()).toBeNull()
    expect(sent).toHaveLength(1)
  })

  it('a draft is stored unencrypted, so saving it with the quote asks, whatever Encrypt says', async () => {
    await open()
    await press('Save Draft')
    expect(sent).toHaveLength(0)
    expect(dialog()?.textContent).toContain('Drafts')
    await press('Save unencrypted')
    expect(sent).toHaveLength(1)
    expect(sent[0].url).toContain('/api/drafts')
  })

  it('a forward asks for the decrypted files too, and Remove quote removes them', async () => {
    const attachments = [{ id: 'pgp-0', filename: 'plan.txt', contentType: 'text/plain', size: 3 }]
    await open({ attachments }, { forward: true })
    await encryptOff()
    expect(target.querySelector('.attachment-chip')?.textContent).toContain('plan.txt')
    type('Own words')
    await press('Send')
    expect(sent).toHaveLength(0)
    await press('Remove quote')
    expect(target.querySelector('.attachment-chip')).toBeNull()
    expect(plain().value).toBe('Own words')
    await press('Send')
    expect(sent).toHaveLength(1)
    expect(sent[0].body.attachments).toBeUndefined()
  })

  it('a decrypted file goes out without internal marks', async () => {
    const attachments = [{ id: 'pgp-0', filename: 'plan.txt', contentType: 'text/plain', size: 3 }]
    await open({ attachments }, { forward: true })
    await press('Send')
    expect(Object.keys(sent[0].body.attachments![0]).sort()).toEqual(['content', 'contentType', 'filename'])
  })

  it('a recipient without a key: the existing error, nothing sent', async () => {
    await open({}, { missing: ['erika@example.test'] })
    await press('Send')
    expect(target.querySelector('.send-error')?.textContent).toMatch(/No PGP public key for erika@example\.test/)
    expect(sent).toHaveLength(0)
  })
})
