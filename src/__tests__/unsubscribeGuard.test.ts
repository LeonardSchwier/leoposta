import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { unmount, flushSync } from 'svelte'
import MessageView from '../components/MessageView.svelte'
import { setMessages, selectMessage, type MailMessage } from '../store'
import { preferences } from '../lib/preferences'
import { mountWith, setFetch, jsonResponse } from './helpers'

const url = 'https://news.example.test/u/42?utm_source=x'
let target: HTMLDivElement
let component: Record<string, never>
let opened: ReturnType<typeof vi.fn>

function show(linkProtection: boolean) {
  preferences.update((p) => ({ ...p, linkProtection }))
  setMessages([{
    id: '1', from: 'Weekly News', fromAddress: 'news@example.test', to: ['erika@example.test'], subject: 'Digest',
    body: 'Hi', date: '2026-11-01T09:00:00Z', flags: ['\\Seen'], folder: 'INBOX', headers: {}, bodyLoaded: true,
    unsubscribe: { url, mailto: null }
  } as unknown as MailMessage])
  selectMessage('1')
  component = mountWith(MessageView, target, {})
  flushSync()
  const button = [...target.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Unsubscribe')!
  button.click()
  flushSync()
}

beforeEach(() => {
  setFetch(async () => jsonResponse(404, {}))
  opened = vi.fn()
  vi.stubGlobal('open', opened)
  target = document.createElement('div')
  document.body.appendChild(target)
})
afterEach(() => {
  unmount(component)
  target.remove()
  vi.unstubAllGlobals()
})

describe('Unsubscribe goes through link protection', () => {
  it('with link protection on, asks in the Open Link dialog first', () => {
    show(true)
    expect(opened).not.toHaveBeenCalled()
    const dialog = document.querySelector('[role="dialog"][aria-label="Open Link"]')!
    expect(dialog.querySelector('.link-host')!.textContent).toBe('news.example.test')
    ;[...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Open')!.click()
    expect(opened).toHaveBeenCalledWith('https://news.example.test/u/42', '_blank', 'noopener,noreferrer')
  })
  it('with link protection off, opens it at once', () => {
    show(false)
    expect(document.querySelector('[role="dialog"][aria-label="Open Link"]')).toBeNull()
    expect(opened).toHaveBeenCalledWith('https://news.example.test/u/42', '_blank', 'noopener,noreferrer')
  })
})
