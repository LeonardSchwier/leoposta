import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, unmount, flushSync, type Component } from 'svelte'
import Compose from '../components/Compose.svelte'
import MessageView from '../components/MessageView.svelte'
import ThreadMessage from '../components/ThreadMessage.svelte'
import SmimeSettings from '../components/SmimeSettings.svelte'
import { smimeLock } from '../lib/smime'
import { pgpLock } from '../lib/pgp'
import { clearCompose, getState, selectMessage, setActiveFolder, setComposeTo, setMessages, type MailMessage } from '../store'

const ERIKA = 'erika@example.test'
const MAX = 'max@example.test'
const PGP = { hasPrivateKey: true, hasPublicKey: true, hasPassphrase: false, unlocked: true }
const CERT = {
  fingerprint: 'AB'.repeat(32), subject: 'Erika Muster', issuer: 'Example Test Issuer', addresses: [ERIKA],
  notBefore: '2026-01-01T00:00:00.000Z', notAfter: '2028-01-01T00:00:00.000Z', canSign: true, canEncrypt: true, expired: false, unlocked: true
}
const READY = { account: ERIKA, hasCertificate: true, canSign: true, canEncrypt: true, unlocked: true, certificates: [CERT] }

interface Call { url: string, method: string, body: Record<string, unknown> }
type Answer = (call: Call) => [number, unknown] | undefined
let calls: Call[]
let target: HTMLDivElement
let mounted: ReturnType<typeof mount> | null

function serve(answer: Answer) {
  calls = []
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call = { url: String(input), method: init.method || 'GET', body: init.body ? JSON.parse(String(init.body)) : {} }
    calls.push(call)
    const [status, data] = answer(call) ?? (call.url.includes('/api/account') ? [200, { connected: true, signature: { enabled: false, text: '' } }] : [404, {}])
    return { ok: status < 400, status, json: async () => data } as Response
  }) as typeof fetch
}

const wait = async (ms = 50) => { await vi.advanceTimersByTimeAsync(ms); flushSync() }
beforeEach(() => {
  vi.useFakeTimers()
  clearCompose()
  setActiveFolder('INBOX')
  mounted = null
  target = document.createElement('div')
  document.body.appendChild(target)
})
afterEach(() => {
  if (mounted) unmount(mounted)
  target.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function show<P extends Record<string, unknown>>(component: Component<P>, props: P) {
  mounted = mount(component, { target, props })
  await wait()
}
const text = (selector: string) => (target.querySelector(selector)?.textContent || '').replace(/\s+/g, ' ').trim()
const button = (label: string) => Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)
async function press(label: string) { button(label)!.click(); await wait() }
async function type(selector: string, value: string) {
  const input = target.querySelector<HTMLInputElement>(selector)!
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await wait(0)
}
async function pick(selector: string, file: File) {
  const input = target.querySelector<HTMLInputElement>(selector)!
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await wait()
}

describe('Compose with S/MIME', () => {
  const composing = (smime: () => object, missing: string[] = [], pgp: object = { ...PGP, hasPrivateKey: false }, send: [number, unknown] = [200, { success: true }]): Answer => ({ url, body }) => {
    if (url.includes('/api/smime/status')) return [200, smime()]
    if (url.includes('/api/pgp/status')) return [200, pgp]
    if (url.includes('/lookup')) return [200, { found: [], missing: missing.filter((m) => (body.recipients as string[]).includes(m)) }]
    if (url.includes('/api/send')) return send
    return undefined
  }
  const open = async (answer: Answer) => { serve(answer); setComposeTo([MAX]); await show(Compose as Component<Record<string, unknown>>, { onClose: () => {} }) }
  const tick = async (label: string) => {
    Array.from(target.querySelectorAll('label.pgp-toggle')).find((l) => l.textContent?.trim() === label)!.querySelector('input')!.click()
    await wait(400)
  }
  const sends = () => calls.filter((c) => c.url.includes('/api/send'))
  const method = () => target.querySelector<HTMLSelectElement>('.pgp-method')

  it('without a certificate offers no choice and stays with OpenPGP', async () => {
    await open(composing(() => ({ ...READY, hasCertificate: false }), [], PGP))
    await tick('Sign')
    expect(method()).toBeNull()
    await press('Send')
    expect(sends()[0].body).toMatchObject({ pgp: { sign: true, encrypt: false } })
    expect(sends()[0].body.smime).toBeUndefined()
  })

  it('uses S/MIME when it is the only one set up', async () => {
    await open(composing(() => READY))
    await tick('Sign'); await tick('Encrypt')
    expect(method()?.value).toBe('smime')
    await press('Send')
    expect(sends()).toHaveLength(1)
    expect(sends()[0].body.smime).toEqual({ sign: true, encrypt: true })
    expect(sends()[0].body.pgp).toBeUndefined()
  })

  it('asks which one to use when both are set up', async () => {
    await open(composing(() => READY, [MAX], PGP))
    await tick('Encrypt')
    expect(method()?.value).toBe('pgp')
    expect(text('[data-testid="pgp-missing"]')).toContain('No PGP key for: max@example.test')
    method()!.value = 'smime'
    method()!.dispatchEvent(new Event('change', { bubbles: true }))
    await wait(400)
    expect(text('[data-testid="pgp-missing"]')).toContain('No S/MIME certificate for: max@example.test')
    await press('Send')
    expect(sends()).toHaveLength(0)
    expect(text('.send-error')).toContain('No valid S/MIME certificate for max@example.test')
  })

  it('a locked key is asked for before anything is sent', async () => {
    let unlocked = false
    const answer = composing(() => ({ ...READY, unlocked }))
    await open((call) => {
      if (!call.url.includes('/api/smime/unlock')) return answer(call)
      unlocked = call.body.passphrase === 'right'
      return unlocked ? [200, { ok: true }] : [401, { error: 'bad_passphrase' }]
    })
    await tick('Sign')
    await press('Send')
    expect(text('.pgp-pass')).toContain('Your S/MIME key')
    await type('#compose-pgp-pass', 'wrong')
    await press('Unlock and send')
    expect(text('.pgp-pass')).toContain('Wrong passphrase')
    expect(sends()).toHaveLength(0)
    await type('#compose-pgp-pass', 'right')
    await press('Unlock and send')
    expect(sends()).toHaveLength(1)
  })

  it('a key that locks at the last moment is asked for, and the mail stays open', async () => {
    await open(composing(() => READY, [], PGP, [423, { error: 'locked', code: 'smime_locked' }]))
    await tick('Sign')
    method()!.value = 'smime'
    method()!.dispatchEvent(new Event('change', { bubbles: true }))
    await wait()
    await press('Send')
    expect(text('.pgp-pass')).toContain('Your S/MIME key')
  })
})

describe('reading S/MIME mail', () => {
  const REMOTE = '<p>Secret text</p><img src="https://tracker.example.test/a.png">'
  const message = (patch: Partial<MailMessage>): MailMessage => ({
    id: '1', from: 'Max', fromAddress: MAX, to: [ERIKA], subject: 'S', body: 'Secret text', date: '2026-12-01T09:00:00Z', flags: ['\\Seen'],
    folder: 'INBOX', headers: {}, bodyLoaded: true, attachments: [], ...patch
  })
  async function read(patch: Partial<MailMessage>, answer: Answer = () => undefined) {
    serve(answer)
    setMessages([message(patch)])
    selectMessage('1')
    await show(MessageView as Component<Record<string, unknown>>, {})
  }
  const opened = { kind: 'smime' as const, encrypted: true, decrypted: true }
  const trusted = { signed: true, verified: true, revocationChecked: true, signerAddresses: [MAX], subject: 'Max', issuer: 'I', authority: 'Example Test Root' }

  it('names the check, the authority and what was not checked', async () => {
    await read({ pgp: { kind: 'smime', ...trusted } })
    expect(text('.pgp-chip.verified')).toBe('✓ signature verified')
    expect(text('[data-testid="pgp-signer"]')).toContain('trusted through Example Test Root. Checked against local revocation lists. The subject, date and recipients are unsigned.')
  })

  it('says that encrypted mail without a signature is not proven unchanged, and never loads its images', async () => {
    await read({ pgp: { ...opened, signed: false }, bodyHtml: REMOTE })
    expect(text('.pgp-banner')).toContain('not signed: the text may have been changed on the way')
    expect(text('.remote-images-banner')).toContain('stay blocked')
    expect(button('Load images')).toBeUndefined()
    expect(target.querySelector('.message-content img[src^="https"]')).toBeNull()
  })

  it('tells in both views that a known address uses another certificate', async () => {
    const pgp = { kind: 'smime' as const, ...trusted, certificateChanged: { issuer: 'Old Issuer', notAfter: '2027-02-03T00:00:00.000Z' } }
    const words = 'Another certificate than before: Leoposta knew one for max@example.test issued by Old Issuer (valid until 2027-02-03).'
    await read({ pgp })
    expect(text('[data-testid="certificate-changed"]')).toContain(words)
    unmount(mounted!)
    await show(ThreadMessage as unknown as Component<Record<string, unknown>>, { message: message({ pgp }), onSaved: () => {} })
    expect(text('[data-testid="certificate-changed"]')).toContain(words)
  })

  it('offers the images of encrypted mail with a trusted signature', async () => {
    await read({ pgp: { ...opened, ...trusted }, bodyHtml: REMOTE })
    expect(button('Load images')).toBeDefined()
  })

  it('the conversation view blocks the same images', async () => {
    serve(() => undefined)
    await show(ThreadMessage as unknown as Component<Record<string, unknown>>, { message: message({ pgp: { ...opened, signed: false }, bodyHtml: REMOTE }), onSaved: () => {} })
    expect(target.textContent).toContain('not signed: the text may have been changed on the way')
    expect(target.textContent).toContain('Remote images stay blocked')
    expect(button('Load images')).toBeUndefined()
  })

  it.each([
    ['smime_no_certificate', 'No S/MIME certificate is set up'], ['smime_wrong_certificate', 'older certificate'],
    ['smime_unsupported', 'does not support'], ['smime_unreadable', 'damaged']
  ])('explains %s', async (error, words) => {
    await read({ body: '', pgp: { kind: 'smime', encrypted: true, decrypted: false, error }, attachments: [{ id: '0', filename: 'smime.p7m', contentType: 'application/pkcs7-mime', size: 9 }] })
    expect(text('.pgp-banner')).toContain(words)
    expect(text('.message-content')).toContain('This S/MIME message is not open. The protected part is attached below as smime.p7m')
  })

  for (const kind of ['smime', 'pgp'] as const) {
    it('locking ' + kind + ' in All Inboxes only clears the decrypted content for its own account', async () => {
      serve(() => [200, { ok: true }])
      const event = { uid: 'e1', kind: 'date' as const, title: 'Private event', location: 'Here', context: 'Context', start: '20270101T120000', end: '', allDay: false, ics: 'BEGIN:VCALENDAR' }
      const pgp = kind === 'smime' ? opened : { encrypted: true, decrypted: true }
      const rows = [ERIKA, MAX].map((email) => message({ id: '1~' + email, pgp, bodyHtml: '<p>Text</p>', events: [event] }))
      setMessages(rows)
      await (kind === 'smime' ? smimeLock : pgpLock)(ERIKA.toUpperCase())
      expect(getState().messages[0]).toMatchObject({ body: '', bodyHtml: '', events: [], invitation: null, pgp: { decrypted: false } })
      expect(getState().messages[1]).toEqual(rows[1])
    })
  }

  it('unlocks with the S/MIME passphrase and locks again without touching OpenPGP mail', async () => {
    await read({ body: '', pgp: { kind: 'smime', encrypted: true, decrypted: false, error: 'smime_locked' } }, ({ url }) => {
      if (url.includes('/api/smime/')) return [200, { ok: true }]
      if (url.includes('/api/message/1')) return [200, message({ pgp: opened })]
      return undefined
    })
    await type('.pgp-unlock input', 'right')
    await press('Unlock')
    expect(calls.find((c) => c.url.includes('/unlock'))?.url).toContain('/api/smime/unlock')
    expect(text('.message-content')).toContain('Secret text')
    setMessages([...getState().messages, message({ id: '2', body: 'PGP text', pgp: { encrypted: true, decrypted: true } })])
    flushSync()
    await press('🔒 Lock key')
    expect(calls.some((c) => c.url.includes('/api/pgp/lock'))).toBe(false)
    expect(getState().messages.map((m) => m.body)).toEqual(['', 'PGP text'])
  })
})

describe('S/MIME settings', () => {
  const file = (size = 3) => new File([new Uint8Array(size)], 'erika.p12')
  let status: object
  const answer: Answer = ({ url, method, body }) => {
    if (url.includes('/smime/status')) return [200, status]
    if (url.includes('/smime/recipients') && method === 'GET') return [200, { recipients: [{ ...CERT, address: MAX, fingerprint: 'CD'.repeat(32), changed: { issuer: 'Old Issuer', notAfter: CERT.notAfter } }] }]
    if (url.includes('/smime/authorities') && method === 'GET') return [200, { authorities: [] }]
    if (url.includes('/smime/revocations') && method === 'GET') return [200, { revocations: [] }]
    if (url.includes('/smime/authorities')) return [200, { trusted: !!body.confirm, authority: { fingerprint: '12'.repeat(32), subject: 'Example Test Root', notAfter: CERT.notAfter } }]
    if (url.includes('/smime/import')) return body.password === 'right' ? [200, { success: true, state: READY }] : [400, { error: 'Wrong password for this certificate file, or the file is damaged' }]
    return [200, { success: true }]
  }
  const open = async (accounts = [ERIKA]) => { serve(answer); await show(SmimeSettings, { accounts }) }
  const posts = (part: string) => calls.filter((c) => c.method !== 'GET' && c.url.includes(part))
  beforeEach(() => { status = { ...READY, hasCertificate: false, certificates: [] } })

  it('imports a file only with two equal passphrases, and clears the secrets', async () => {
    await open()
    await press('Import certificate')
    expect(text('[role=status]')).toContain('Choose your certificate file')
    await pick('#smime-file', file())
    await type('#smime-passphrase', 'short'); await type('#smime-repeat', 'short')
    await press('Import certificate')
    expect(text('[role=status]')).toContain('at least 8 characters')
    await type('#smime-passphrase', 'long passphrase'); await type('#smime-repeat', 'long passphrasf')
    await press('Import certificate')
    expect(text('[role=status]')).toContain('differ')
    expect(posts('/import')).toHaveLength(0)
    await type('#smime-repeat', 'long passphrase'); await type('#smime-file-password', 'wrong')
    await press('Import certificate')
    expect(text('[role=status]')).toContain('Wrong password for this certificate file')
    await type('#smime-file-password', 'right')
    await press('Import certificate')
    expect(posts('/import').at(-1)?.body).toEqual({ file: 'AAAA', password: 'right', passphrase: 'long passphrase' })
    expect(text('[role=status]')).toContain('Certificate imported')
    for (const id of ['smime-passphrase', 'smime-repeat', 'smime-file-password']) expect(target.querySelector<HTMLInputElement>(`#${id}`)!.value).toBe('')
  })

  it('refuses a file that is too large without sending it', async () => {
    await open()
    await pick('#smime-file', file(256 * 1024 + 1))
    await type('#smime-passphrase', 'long passphrase'); await type('#smime-repeat', 'long passphrase')
    await press('Import certificate')
    expect(text('[role=status]')).toContain('too large')
    expect(posts('/import')).toHaveLength(0)
  })

  it('shows the state of a certificate and removes it only after a question', async () => {
    status = { ...READY, certificates: [{ ...CERT, expired: true, canSign: false }] }
    await open()
    expect(text('[data-testid="smime-own"]')).toContain('not valid today (2026-01-01 to 2028-01-01) · can encrypt · unlocked')
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    target.querySelector<HTMLButtonElement>('[data-testid="smime-own"] .btn-tiny-danger')!.click()
    await wait()
    expect(posts('/certificates/')).toHaveLength(0)
    ask.mockReturnValue(true)
    target.querySelector<HTMLButtonElement>('[data-testid="smime-own"] .btn-tiny-danger')!.click()
    await wait()
    expect(posts('/certificates/')[0].method).toBe('DELETE')
  })

  it('trusts an authority only after its fingerprint was confirmed', async () => {
    await open()
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await pick('#smime-authority', file())
    expect(ask.mock.calls[0][0]).toContain('1212 1212 1212')
    expect(posts('/authorities').map((c) => c.body.confirm)).toEqual([undefined])
    ask.mockReturnValue(true)
    await pick('#smime-authority', file())
    expect(posts('/authorities').map((c) => c.body.confirm)).toEqual([undefined, undefined, '12'.repeat(32)])
    expect(text('[role=status]')).toContain('Example Test Root is trusted')
  })

  it('removes a learned certificate, and reads the chosen account', async () => {
    await open([ERIKA, MAX])
    expect(text('[data-testid="smime-recipients"]')).toContain('replaced one issued by Old Issuer')
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    target.querySelector<HTMLButtonElement>(`[aria-label="Remove certificate of ${MAX}"]`)!.click()
    await wait()
    expect(posts('/recipients/')[0].url).toContain(encodeURIComponent(MAX))
    const select = target.querySelector<HTMLSelectElement>('#smime-account')!
    select.value = MAX
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await wait()
    expect(select.value).toBe(MAX)
    expect(calls.filter((c) => c.url.includes('/smime/status')).length).toBeGreaterThan(2)
  })
})
