// @vitest-environment jsdom
// MessageView: an encrypted attachment opens decrypted in the preview; a
// locked key is unlocked in the preview (wrong passphrase first); the
// preview's Download saves the decrypted bytes; errors are shown; a double
// click decrypts once; switching messages drops a late answer.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
// PDF.js needs a real canvas: the renderer is replaced here and runs for real
// in tests/e2e-real (Chromium) and tests/desktop (WebKitGTK).
const pdf = vi.hoisted(() => ({ calls: [] as Uint8Array[], fail: false }))
vi.mock('../lib/pdfRender', () => ({
  MAX_PDF_PAGES: 50,
  renderPdfInto: async (container: HTMLElement, data: ArrayBuffer) => {
    pdf.calls.push(new Uint8Array(data))
    if (pdf.fail) throw new Error('Invalid PDF structure')
    const c = document.createElement('canvas')
    c.className = 'pdf-page'
    container.appendChild(c)
    return { pages: 1, shown: 1 }
  }
}))
import MessageView from '../components/MessageView.svelte'
import { setMessages, selectMessage, setActiveFolder, type MailMessage } from '../store'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function message(id: string, attachments: MailMessage['attachments']): MailMessage {
  return {
    id, from: 'Max', fromAddress: 'max@example.test', to: ['erika@example.test'], subject: `S${id}`,
    body: 'Anbei.', date: '2026-11-01T09:00:00Z', flags: ['\\Seen'], folder: 'INBOX', headers: {},
    bodyLoaded: true, attachments
  } as MailMessage
}

const ENC = { id: '0', filename: 'notes.txt.asc', contentType: 'application/pgp-encrypted', size: 900, encrypted: true }

interface Stub { calls: string[], release?: () => void }
function stub(opts: { locked?: boolean, status?: number, hold?: boolean, pass?: string, pdf?: boolean, signed?: boolean, verified?: boolean | null, parts?: boolean, partStatus?: number, gnupgAsk?: boolean }): Stub {
  const st: Stub = { calls: [] }
  let locked = !!opts.locked
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    st.calls.push(url)
    if (url.includes('/api/pgp/unlock')) {
      const { passphrase } = JSON.parse(String(init.body))
      if (passphrase !== opts.pass) return new Response(JSON.stringify({ error: 'bad_passphrase' }), { status: 401 })
      locked = false
      return new Response(JSON.stringify({ ok: true }))
    }
    if (/\/attachment\/1\?/.test(url)) {
      if (opts.hold) await new Promise<void>((r) => { st.release = r })
      return new Response('offen', { status: 200, headers: { 'content-type': 'text/plain' } })
    }
    if (url.includes('/api/pgp/gnupg')) {
      if (init.method === 'PUT') { opts.gnupgAsk = false; return new Response(JSON.stringify({ success: true }), { status: 200 }) }
      return new Response(JSON.stringify({ available: true, enabled: null, keys: [] }), { status: 200 })
    }
    if (url.includes('/decrypted')) {
      const isInfo = url.includes('/decrypted/info')
      if (opts.gnupgAsk) return new Response(JSON.stringify({ error: 'pgp_gnupg_available', keyIds: ['110AA9DAE4F8AF07'] }), { status: 409 })
      if (opts.hold && isInfo) await new Promise<void>((r) => { st.release = r })
      if (locked) return new Response(JSON.stringify({ error: 'pgp_locked' }), { status: 423 })
      if (opts.status) return new Response(JSON.stringify({ error: 'x' }), { status: opts.status })
      if (isInfo) {
        return new Response(JSON.stringify({
          filename: opts.pdf ? 'report.pdf' : 'notes.txt', contentType: opts.pdf ? 'application/pdf' : 'text/plain', size: 17,
          signed: !!opts.signed, verified: opts.signed ? opts.verified ?? null : null, signer: opts.signed ? '0123456789abcdef' : null,
          parts: opts.parts ? [{ id: '0', filename: 'plan.bin', contentType: 'application/octet-stream', size: 3 }] : []
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('part=0')) {
        if (opts.partStatus) return new Response(JSON.stringify({ error: 'x' }), { status: opts.partStatus })
        return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'application/octet-stream' } })
      }
      if (opts.pdf) return new Response('%PDF-1.4 decrypted', { status: 200, headers: { 'content-type': 'application/pdf' } })
      return new Response('Geheime Notiz ✓', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } })
    }
    return new Response('{}', { status: 404 })
  }) as typeof fetch
  return st
}

let target: HTMLDivElement
let saved: Blob[]
beforeEach(() => {
  target = document.createElement('div')
  document.body.appendChild(target)
  saved = []
  URL.createObjectURL = ((b: Blob) => { saved.push(b); return `blob:test/${saved.length}` }) as typeof URL.createObjectURL
  URL.revokeObjectURL = () => {}
  pdf.calls = []
  pdf.fail = false
  setActiveFolder('INBOX')
  setMessages([message('1', [ENC, { id: '1', filename: 'plain.txt', contentType: 'text/plain', size: 2 }]), message('2', [])])
  selectMessage('1')
})
afterEach(() => target.remove())

const attButton = (name: string) => Array.from(target.querySelectorAll('button.att-main')).find((b) => b.textContent?.includes(name)) as HTMLButtonElement
const modal = () => document.querySelector('.preview-modal')
const decryptCalls = (s: Stub) => s.calls.filter((u) => u.includes('/decrypted'))

describe('MessageView: encrypted attachments', () => {
  it('is marked as encrypted and titled "Decrypt and preview"', () => {
    stub({})
    const c = mount(MessageView, { target, props: {} })
    flushSync()
    expect(attButton('notes.txt.asc').title).toBe('Decrypt and preview notes.txt.asc')
    expect(attButton('notes.txt.asc').textContent).toContain('🔐')
    expect(attButton('plain.txt').textContent).not.toContain('🔐')
    unmount(c)
  })

  it('opens decrypted: the plaintext and its decrypted name; Download saves the decrypted bytes', async () => {
    const s = stub({})
    const c = mount(MessageView, { target, props: {} })
    flushSync()
    attButton('notes.txt.asc').click()
    await sleep(30)
    flushSync()
    expect(decryptCalls(s)).toEqual(['/api/message/1/attachment/0/decrypted/info?folder=INBOX', '/api/message/1/attachment/0/decrypted?folder=INBOX'])
    expect(modal()?.querySelector('.preview-title')?.textContent).toBe('notes.txt')
    expect(modal()?.querySelector('pre.preview-text')?.textContent).toBe('Geheime Notiz ✓')
    ;(modal()!.querySelector('button[aria-label="Download"]') as HTMLButtonElement).click()
    await sleep(10)
    expect(saved).toHaveLength(1)
    expect(await saved[0].text()).toBe('Geheime Notiz ✓')
    expect(s.calls.filter((u) => /attachment\/0\?/.test(u)), 'not the encrypted original').toHaveLength(0)
    unmount(c)
  })

  it('locked: asks for the passphrase in the preview, a wrong one is an error, the right one shows the file', async () => {
    const s = stub({ locked: true, pass: 'richtig' })
    const c = mount(MessageView, { target, props: {} })
    flushSync()
    attButton('notes.txt.asc').click()
    await sleep(30)
    flushSync()
    const input = modal()!.querySelector('input[type="password"]') as HTMLInputElement
    expect(modal()!.textContent).toContain('Your private key is locked')
    const submit = () => {
      ;(modal()!.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }))
    }
    input.value = 'falsch'
    input.dispatchEvent(new Event('input'))
    submit()
    await sleep(30)
    flushSync()
    expect(modal()!.querySelector('[role="alert"]')?.textContent).toContain('Wrong passphrase')
    input.value = 'richtig'
    input.dispatchEvent(new Event('input'))
    submit()
    await sleep(30)
    flushSync()
    expect(modal()?.querySelector('pre.preview-text')?.textContent).toBe('Geheime Notiz ✓')
    expect(decryptCalls(s).filter((u) => u.includes('/info'))).toHaveLength(2)
    unmount(c)
  })

  it('no key / not for this key: the preview explains it', async () => {
    stub({ status: 409 })
    let c = mount(MessageView, { target, props: {} })
    flushSync()
    attButton('notes.txt.asc').click()
    await sleep(30)
    flushSync()
    expect(modal()!.textContent).toContain('Settings → PGP')
    unmount(c)
    stub({ status: 422 })
    c = mount(MessageView, { target, props: {} })
    flushSync()
    attButton('notes.txt.asc').click()
    await sleep(30)
    flushSync()
    expect(modal()!.textContent).toContain('not encrypted to your key')
    unmount(c)
  })

  it('a double click decrypts once; another message selected meanwhile drops the answer', async () => {
    const s = stub({ hold: true })
    const c = mount(MessageView, { target, props: {} })
    flushSync()
    attButton('notes.txt.asc').click()
    attButton('notes.txt.asc').click()
    await sleep(10)
    expect(decryptCalls(s)).toHaveLength(1)
    selectMessage('2')
    flushSync()
    s.release!()
    await sleep(30)
    flushSync()
    expect(modal()).toBeNull()
    expect(saved).toHaveLength(0)
    unmount(c)
  })

  it('a decrypted PDF is drawn by PDF.js from the decrypted bytes, not framed; a broken one is explained', async () => {
    stub({ pdf: true })
    setMessages([message('1', [{ ...ENC, filename: 'report.pdf.gpg' }])])
    let c = mount(MessageView, { target, props: {} })
    flushSync()
    attButton('report.pdf.gpg').click()
    await sleep(50)
    flushSync()
    expect(new TextDecoder().decode(pdf.calls[0])).toBe('%PDF-1.4 decrypted')
    expect(modal()!.querySelector('canvas.pdf-page')).not.toBeNull()
    expect(modal()!.querySelector('iframe')).toBeNull()
    expect(modal()!.querySelector('.preview-title')?.textContent).toBe('report.pdf')
    unmount(c)
    document.querySelectorAll('.preview-backdrop').forEach((n) => n.remove())

    pdf.fail = true
    c = mount(MessageView, { target, props: {} })
    flushSync()
    attButton('report.pdf.gpg').click()
    await sleep(50)
    flushSync()
    expect(modal()!.querySelector('[role="alert"]')?.textContent).toContain('This PDF could not be shown')
    expect(modal()!.querySelector('button[aria-label="Download"]')).not.toBeNull()
    unmount(c)
  })

  it('a plain attachment: a double click fetches once and shows one preview', async () => {
    const s = stub({ hold: true })
    const c = mount(MessageView, { target, props: {} })
    flushSync()
    attButton('plain.txt').click()
    attButton('plain.txt').click()
    await sleep(10)
    expect(s.calls.filter((u) => /\/attachment\/1\?/.test(u))).toHaveLength(1)
    s.release!()
    await sleep(30)
    flushSync()
    expect(document.querySelectorAll('.preview-modal')).toHaveLength(1)
    expect(modal()?.querySelector('pre.preview-text')?.textContent).toBe('offen')
    unmount(c)
  })

  it('shows the signature of the decrypted file', async () => {
    for (const [verified, text] of [[true, 'signature verified'], [false, 'signature invalid'], [null, 'unknown key']] as const) {
      stub({ signed: true, verified })
      const c = mount(MessageView, { target, props: {} })
      flushSync()
      attButton('notes.txt.asc').click()
      await sleep(30)
      flushSync()
      expect(modal()!.querySelector('[data-testid="preview-signature"]')?.textContent).toContain(text)
      unmount(c)
      document.querySelectorAll('.preview-backdrop').forEach((n) => n.remove())
    }
    stub({})
    const c = mount(MessageView, { target, props: {} })
    flushSync()
    attButton('notes.txt.asc').click()
    await sleep(30)
    flushSync()
    expect(modal()!.querySelector('[data-testid="preview-signature"]')).toBeNull()
    unmount(c)
  })

  it('lists the attachments inside the decrypted message; one downloads decrypted', async () => {
    const s = stub({ parts: true })
    const c = mount(MessageView, { target, props: {} })
    flushSync()
    attButton('notes.txt.asc').click()
    await sleep(30)
    flushSync()
    const part = modal()!.querySelector('.preview-parts button') as HTMLButtonElement
    expect(part.textContent).toContain('plan.bin')
    part.click()
    await sleep(30)
    expect(s.calls).toContain('/api/message/1/attachment/0/decrypted?folder=INBOX&part=0')
    expect(saved).toHaveLength(1)
    expect(new Uint8Array(await saved[0].arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    unmount(c)
  })

  it('a failed inner download is reported next to the list; the decrypted text stays', async () => {
    stub({ parts: true, partStatus: 404 })
    const c = mount(MessageView, { target, props: {} })
    flushSync()
    attButton('notes.txt.asc').click()
    await sleep(30)
    flushSync()
    ;(modal()!.querySelector('.preview-parts button') as HTMLButtonElement).click()
    await sleep(30)
    flushSync()
    expect(modal()!.querySelector('.preview-parts [role="alert"]')?.textContent).toContain('no longer on the server')
    expect(modal()!.querySelector('pre.preview-text')?.textContent).toBe('Geheime Notiz ✓')
    expect(saved).toHaveLength(0)
    unmount(c)
  })

  it('a file only GnuPG can open asks once in the preview, then opens it', async () => {
    const s = stub({ gnupgAsk: true })
    const c = mount(MessageView, { target, props: {} })
    flushSync()
    attButton('notes.txt.asc').click()
    await sleep(40)
    flushSync()
    expect(modal()!.textContent).toContain('110AA9DAE4F8AF07')
    const use = Array.from(modal()!.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Use GnuPG keys') as HTMLButtonElement
    use.click()
    await sleep(60)
    flushSync()
    expect(s.calls.some((u) => u.includes('/api/pgp/gnupg'))).toBe(true)
    expect(modal()?.querySelector('pre.preview-text')?.textContent).toBe('Geheime Notiz ✓')
    unmount(c)
  })
})
