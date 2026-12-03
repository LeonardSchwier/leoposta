// @vitest-environment jsdom
// Several PGP keys and GnuPG, as the user meets them:
// - mail for a key that is not set up names the key and says what to do;
// - mail only GnuPG can read asks once ("Use GnuPG keys"); the answer is
//   saved and the message is read again; "No" is saved too;
// - a GnuPG dialog that was cancelled can be tried again;
// - the setup screen asks once when GnuPG has keys and nothing was decided;
// - Settings lists every own key with its state, makes one the default,
//   removes one.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import PgpUnlock from '../components/PgpUnlock.svelte'
import GnupgConsent from '../components/GnupgConsent.svelte'
import PgpOwnKeys from '../components/PgpOwnKeys.svelte'
import { setMessages, setActiveFolder, getState, type MailMessage } from '../store'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
interface Call { url: string, method: string, body: unknown }
let calls: Call[] = []
let gnupg = { available: true, enabled: null as boolean | null, keys: [{ fingerprint: 'CEB32A4FA4E74B90AAAAAAAAAAAAAAAAAAAAAAAA', userIds: ['Erika Muster <erika@example.test>'] }] }
let messageAfter: Record<string, unknown> = {}

beforeEach(() => {
  calls = []
  gnupg = { available: true, enabled: null, keys: [{ fingerprint: 'CEB32A4FA4E74B90AAAAAAAAAAAAAAAAAAAAAAAA', userIds: ['Erika Muster <erika@example.test>'] }] }
  messageAfter = { body: 'entschlüsselt', bodyHtml: '', pgp: { encrypted: true, decrypted: true, via: 'gnupg' }, attachments: [] }
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    const method = init.method || 'GET'
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, method, body })
    const ok = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status })
    if (url.includes('/api/pgp/gnupg')) {
      if (method === 'PUT') { gnupg.enabled = (body as { enabled: boolean }).enabled; return ok({ success: true, enabled: gnupg.enabled }) }
      return ok(gnupg)
    }
    if (url.includes('/api/message/')) return ok({ id: '1', ...messageAfter })
    if (/\/api\/pgp\/keys\/[^/]+\/default$/.test(url) && method === 'PUT') return ok({ success: true })
    if (/\/api\/pgp\/keys\/[^/]+$/.test(url) && method === 'DELETE') return ok({ success: true })
    return ok({}, 404)
  }) as typeof fetch
  setActiveFolder('INBOX')
})
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks() })

function mountIt(component: any, props: Record<string, unknown>) {
  const target = document.createElement('div')
  document.body.appendChild(target)
  return { c: mount(component, { target, props }), target }
}
const button = (root: ParentNode, name: RegExp) =>
  Array.from(root.querySelectorAll('button')).find((b) => name.test(b.textContent || '')) as HTMLButtonElement
function msg(pgp: Record<string, unknown>): MailMessage {
  const m = { id: '1', from: 'Max', fromAddress: 'max@example.test', to: [], subject: 'S', body: '', date: '2026-12-01T09:00:00Z', flags: [], folder: 'INBOX', headers: {}, bodyLoaded: true, pgp } as unknown as MailMessage
  setMessages([m])
  return m
}

describe('the PGP banner', () => {
  it('mail for a key that is not set up names the key and says what to do', () => {
    const { c, target } = mountIt(PgpUnlock, { msg: msg({ encrypted: true, decrypted: false, error: 'pgp_wrong_key', keyIds: ['110AA9DAE4F8AF07'] }) })
    flushSync()
    expect(target.textContent).toContain('not set up in Leoposta (key ID 110AA9DAE4F8AF07)')
    expect(target.textContent).toContain('Settings → PGP')
    expect(target.textContent).not.toContain('No decryption key packets found')
    unmount(c)
  })

  it('mail only GnuPG can read: "Use GnuPG keys" saves yes and reads the message again', async () => {
    const { c, target } = mountIt(PgpUnlock, { msg: msg({ encrypted: true, decrypted: false, error: 'pgp_gnupg_available', keyIds: ['110AA9DAE4F8AF07'], gnupgKey: 'CEB32A4FA4E74B90AAAAAAAAAAAAAAAAAAAAAAAA' }) })
    flushSync()
    expect(target.textContent).toContain('GnuPG')
    expect(target.textContent).toMatch(/stays in GnuPG/)
    button(target, /^Use GnuPG keys$/).click()
    await sleep(30)
    expect(calls.find((x) => x.method === 'PUT' && x.url.includes('/api/pgp/gnupg'))?.body).toEqual({ enabled: true })
    expect(calls.some((x) => x.url.includes('/api/message/1'))).toBe(true)
    expect(getState().messages[0].body).toBe('entschlüsselt')
    unmount(c)
  })

  it('"No" is saved as well (the question is not asked again)', async () => {
    const { c, target } = mountIt(PgpUnlock, { msg: msg({ encrypted: true, decrypted: false, error: 'pgp_gnupg_available', keyIds: ['110AA9DAE4F8AF07'] }) })
    flushSync()
    button(target, /^Don.t use GnuPG$/).click()
    await sleep(30)
    expect(calls.find((x) => x.method === 'PUT')?.body).toEqual({ enabled: false })
    unmount(c)
  })

  it('a cancelled GnuPG dialog can be tried again', async () => {
    const { c, target } = mountIt(PgpUnlock, { msg: msg({ encrypted: true, decrypted: false, error: 'gpg_failed' }) })
    flushSync()
    expect(target.textContent).toContain('GnuPG could not decrypt')
    button(target, /^Try again$/).click()
    await sleep(30)
    expect(calls.some((x) => x.url.includes('/api/message/1'))).toBe(true)
    unmount(c)
  })
})

describe('GnupgConsent on the setup screen (mode "setup")', () => {
  it('asks once when GnuPG has keys and nothing was decided; hides after an answer', async () => {
    const { c, target } = mountIt(GnupgConsent, { mode: 'setup' })
    await sleep(30)
    flushSync()
    expect(target.textContent).toContain('Erika Muster')
    button(target, /^Use GnuPG keys$/).click()
    await sleep(30)
    flushSync()
    expect(gnupg.enabled).toBe(true)
    expect(target.querySelector('[data-testid="gnupg-consent"]')).toBeNull()
    unmount(c)
  })

  it('says nothing when GnuPG has no keys or the question was answered', async () => {
    gnupg.available = false
    let m = mountIt(GnupgConsent, { mode: 'setup' })
    await sleep(30)
    flushSync()
    expect(m.target.querySelector('[data-testid="gnupg-consent"]')).toBeNull()
    unmount(m.c)
    gnupg.available = true
    gnupg.enabled = false
    m = mountIt(GnupgConsent, { mode: 'setup' })
    await sleep(30)
    flushSync()
    expect(m.target.querySelector('[data-testid="gnupg-consent"]')).toBeNull()
    unmount(m.c)
  })
})

describe('Settings: own keys', () => {
  const keys = [
    { fingerprint: '176FF5A0A191A846BBBBBBBBBBBBBBBBBBBBBBBB', keyIds: ['176FF5A0A191A846', '899D587216C2D05C'], userIds: [{ name: 'Erika Muster', email: 'erika@example.test' }], hasPassphrase: true, unlocked: false, isDefault: true },
    { fingerprint: 'CEB32A4FA4E74B90AAAAAAAAAAAAAAAAAAAAAAAA', keyIds: ['CEB32A4FA4E74B90', '110AA9DAE4F8AF07'], userIds: [{ name: 'Erika Muster', email: 'erika@example.test' }], hasPassphrase: true, unlocked: true, isDefault: false }
  ]
  it('lists every key with its state; Make default and Remove act on that key', async () => {
    const changed = vi.fn()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const { c, target } = mountIt(PgpOwnKeys, { keys, account: 'erika@example.test', onChanged: changed })
    flushSync()
    const rows = target.querySelectorAll('[data-testid="pgp-own-key"]')
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('Default for signing')
    expect(rows[0].textContent).toContain('locked')
    expect(rows[1].textContent).toContain('unlocked')
    expect(rows[1].textContent).toContain('110AA9DAE4F8AF07')
    button(rows[1], /^Make default$/).click()
    await sleep(20)
    expect(calls.find((x) => x.method === 'PUT' && /\/api\/pgp\/keys\/CEB32A4F/.test(x.url))).toBeTruthy()
    button(rows[1], /^Remove$/).click()
    await sleep(20)
    expect(calls.find((x) => x.method === 'DELETE' && /\/api\/pgp\/keys\/CEB32A4F/.test(x.url))).toBeTruthy()
    expect(changed).toHaveBeenCalledTimes(2)
    unmount(c)
  })
})
