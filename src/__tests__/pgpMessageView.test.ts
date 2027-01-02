import contract from '../../docs/contracts/mail-signatures.json'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import MessageView from '../components/MessageView.svelte'
import { setMessages, selectMessage, setActiveFolder, type MailMessage } from '../store'

let target: HTMLDivElement
let view: ReturnType<typeof mount> | null = null
beforeEach(() => {
  target = document.createElement('div')
  document.body.appendChild(target)
  setActiveFolder('INBOX')
})
afterEach(() => {
  if (view) unmount(view)
  view = null
  target.remove()
})

function show(patch: Partial<MailMessage>) {
  setMessages([{
    id: '1', from: 'Erika Muster', fromAddress: 'Erika@example.test', to: ['max@example.test'], subject: 'S', body: 'Genuine text',
    date: '2026-11-01T09:00:00Z', flags: ['\\Seen'], folder: 'INBOX', headers: {}, bodyLoaded: true, attachments: [], ...patch
  }])
  selectMessage('1')
  view = mount(MessageView, { target })
  flushSync()
}
const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const text = (el: Element | null) => (el?.textContent || '').replace(/\s+/g, ' ').trim()

describe('content the signature or encryption does not cover', () => {
  const plan = { id: 'pgp-0', filename: 'plan.pdf', contentType: 'application/pdf', size: 3 }
  const evil = { id: '1', filename: 'evil.pdf', contentType: 'application/pdf', size: 3, outside: true }

  it('is shown apart from the signed text and labelled as not signed', () => {
    show({ pgp: { signed: true, verified: true, outside: { text: 'EVIL footer', html: true } }, attachments: [plan, evil] })
    const outside = byId('pgp-outside')
    expect(text(outside)).toContain('Not signed')
    expect(text(outside)).toContain('EVIL footer')
    expect(text(outside)).toContain('formatted')
    expect(text(outside)).toContain('evil.pdf')
    expect(text(outside)).not.toContain('plan.pdf')
    expect(text(target.querySelector('.message-content'))).not.toContain('EVIL')
    expect(text(target.querySelector('.attachments'))).toContain('1 Attachment')
    expect(text(target.querySelector('.attachments'))).not.toContain('evil.pdf')
  })

  it('is labelled as outside the encrypted part of an encrypted mail, also when it is only a file', () => {
    show({ pgp: { encrypted: true, decrypted: true }, attachments: [evil] })
    expect(text(byId('pgp-outside'))).toContain('Outside the encrypted part')
    expect(target.querySelector('.attachments')).toBeNull()
  })

  it('is absent when everything is covered', () => {
    show({ pgp: { signed: true, verified: true }, attachments: [plan] })
    expect(byId('pgp-outside')).toBeNull()
  })
})

describe('who signed', () => {
  const signedBy = (addresses: string[] | undefined, more: MailMessage['pgp'] = {}) =>
    ({ signed: true, verified: true, signer: '0123456789abcdef', signerAddresses: addresses, ...more })

  it.each(contract.authors)('labels the OpenPGP signer for From "$from"', ({ from, mailbox, matches }) => {
    show({ from, fromAddress: mailbox ?? '', pgp: signedBy([contract.signer]) })
    expect(!!target.querySelector('.pgp-chip.verified')).toBe(matches)
    if (matches) {
      expect(text(byId('pgp-signed'))).toContain('signature verified')
      expect(text(byId('pgp-signer'))).toBe(`Signed by ${contract.signer}`)
    } else {
      expect(text(byId('pgp-signed'))).toContain(`Signed by ${contract.signer}, not by the sender`)
    }
  })

  it('is green only for a key of the sender (addresses compared without case)', () => {
    show({ pgp: signedBy(['other@example.test', 'erika@example.test']) })
    expect(target.querySelector('.pgp-chip')?.classList.contains('verified')).toBe(true)
    expect(text(byId('pgp-signed'))).toContain('signature verified')
    expect(text(byId('pgp-signer'))).toBe('Signed by erika@example.test')
  })

  for (const encrypted of [false, true]) {
    it(`warns about a valid signature of somebody else (${encrypted ? 'encrypted' : 'signed only'})`, () => {
      show({ pgp: signedBy(['mallory@example.test'], encrypted ? { encrypted: true, decrypted: true } : {}) })
      expect(target.querySelector('.pgp-chip.verified')).toBeNull()
      expect(target.textContent).not.toContain('signature verified')
      expect(text(target.querySelector('.pgp-chip'))).toBe('⚠ Signed by mallory@example.test, not by the sender')
    })
  }

  it('warns when the key names no address, and shows its key ID', () => {
    show({ pgp: signedBy(undefined) })
    expect(target.querySelector('.pgp-chip.verified')).toBeNull()
    expect(text(target.querySelector('.pgp-chip'))).toBe('⚠ Signed by key 0123456789ABCDEF, not confirmed as the sender')
  })

  it('names the key of a signature that is invalid or cannot be checked', () => {
    show({ pgp: { signed: true, verified: false, signer: '0123456789abcdef', signerAddresses: [] } })
    expect(text(byId('pgp-signed'))).toContain('signature invalid')
    expect(text(byId('pgp-signer'))).toBe('Key ID 0123456789ABCDEF')
  })
})

describe('where the PGP status is shown', () => {
  for (const [name, pgp] of [
    ['signed', { signed: true, verified: true, signerAddresses: ['erika@example.test'] }],
    ['decrypted', { encrypted: true, decrypted: true }],
    ['locked', { encrypted: true, decrypted: false, error: 'pgp_locked', armored: 'x' }]
  ] as const) {
    it(`is in the message header, not next to the mail content (${name})`, () => {
      show({ bodyHtml: '<p>Genuine</p>', pgp: pgp as unknown as MailMessage['pgp'] })
      expect(target.querySelector('.view-header .pgp-banner')).not.toBeNull()
      expect(target.querySelector('.message-content .pgp-banner')).toBeNull()
    })
  }
})

it('previews the link destination and clears it when the message closes', () => {
  const url = 'https://dest.example.test/details'
  show({ bodyHtml: `<a href="${url}">View details</a>` })
  const link = target.querySelector<HTMLAnchorElement>('.html-body a')!
  const preview = () => document.querySelector('[data-testid="link-preview"]')
  link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  flushSync()
  expect(preview()?.textContent).toBe(url)
  link.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
  flushSync()
  expect(preview()).toBeNull()
  link.focus()
  flushSync()
  expect(preview()?.textContent).toBe(url)
  selectMessage(null)
  flushSync()
  expect(preview()).toBeNull()
})
