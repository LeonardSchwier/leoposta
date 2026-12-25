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
