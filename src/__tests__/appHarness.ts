import { vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import App from '../App.svelte'
import { store, setActiveFolder, setFolders, setError, type Folder, type MailMessage } from '../store'

export const nextTurn = () => new Promise<void>((r) => { setImmediate(r) })

export interface Call { method: string, path: string, query: URLSearchParams, account: string, body: Record<string, unknown> }

export const mail = (id: string, extra: Partial<MailMessage> = {}): MailMessage => ({
  id, from: `Erika ${id}`, fromAddress: 'erika@example.test', to: ['max@example.test'], subject: `Subject ${id}`, body: '',
  date: new Date(Date.UTC(2026, 10, 30 - Number(id), 9)).toISOString(), flags: ['\\Seen'], folder: 'INBOX', headers: {}, ...extra
})

export const ACCOUNTS = [
  { id: 'a1', email: 'erika@example.test', name: 'Erika' },
  { id: 'a2', email: 'max@example.test', name: 'Max' }
]

export const FOLDERS: Folder[] = [
  { id: 'INBOX', name: 'INBOX' },
  { id: 'Archive', name: 'Archive', specialUse: '\\Archive' },
  { id: 'Trash', name: 'Trash', specialUse: '\\Trash' },
  { id: 'Work', name: 'Work' }
]

export interface Backend {
  calls: Call[]
  folders: Folder[]
  lists: Record<string, MailMessage[]>
  answer: (c: Call) => unknown | Promise<unknown>
}

class FakeEventSource {
  constructor(readonly url: string) {}
  addEventListener() {}
  close() {}
}

export function fakeBackend(): Backend {
  const backend: Backend = { calls: [], folders: [...FOLDERS], lists: { INBOX: [mail('1'), mail('2'), mail('3')] }, answer: () => undefined }
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: { method?: string, body?: string, headers?: Record<string, string> }) => {
    const url = new URL(String(input), 'http://localhost')
    const c: Call = {
      method: init?.method || 'GET', path: url.pathname.replace(/^\/api/, ''), query: url.searchParams,
      account: new Headers(init?.headers).get('x-account') || '', body: init?.body ? JSON.parse(init.body) : {}
    }
    backend.calls.push(c)
    const own = await backend.answer(c)
    if (own instanceof Response) return own
    return new Response(JSON.stringify(own ?? defaults(backend, c)), { status: 200, headers: { 'content-type': 'application/json' } })
  }))
  return backend
}

function defaults(b: Backend, c: Call): unknown {
  if (c.path === '/accounts') return ACCOUNTS
  if (c.path === '/active-account') return { email: ACCOUNTS[0].email, success: true }
  if (c.path === '/folders') return { folders: b.folders }
  if (c.path === '/messages') {
    const list = b.lists[c.query.get('folder') || ''] || []
    return { messages: list, total: list.length }
  }
  const one = /^\/message\/([^/]+)$/.exec(c.path)
  if (one && c.method === 'GET') {
    const flags = (b.lists[c.query.get('folder') || ''] || []).find((m) => m.id === one[1])?.flags || []
    return { body: `Body of ${one[1]}`, flags: [...new Set([...flags, '\\Seen'])] }
  }
  return { success: true, folder: 'Archive', uid: 90 }
}

export const failure = (status: number, error: string) => new Response(JSON.stringify({ error }), { status })

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 })
HTMLElement.prototype.scrollIntoView ??= () => {}

export async function startApp() {
  store.update((s) => ({ ...s, accounts: [], activeAccountId: null, isComposing: false }))
  setActiveFolder('INBOX')
  setFolders([])
  setError(null)
  localStorage.clear()
  const target = document.createElement('div')
  document.body.appendChild(target)
  const app = mount(App, { target })
  const all = <T extends HTMLElement = HTMLElement>(sel: string) => [...target.querySelectorAll<T>(sel)]
  const settle = async () => {
    for (let i = 0; i < 6; i++) await nextTurn()
    flushSync()
  }
  const until = (check: () => void) => vi.waitFor(() => { flushSync(); check() })
  const row = (n: string) => all('.message-row').find((r) => r.textContent!.includes(`Subject ${n}`))!
  await vi.waitFor(() => { flushSync(); if (!target.querySelector('.message-row')) throw new Error(`no rows yet: ${target.textContent!.replace(/\s+/g, ' ').slice(0, 300)}`) }, { timeout: 5000 })
  await settle()
  return {
    target, all, settle, until, row,
    async click(el: Element, init: MouseEventInit = {}) {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }))
      await settle()
    },
    async press(key: string, init: KeyboardEventInit = {}, on: EventTarget = document.activeElement || document.body) {
      on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
      await settle()
    },
    sidebar: (label: string) => all('.sidebar .folder-item').find((b) => b.querySelector('.folder-name')?.textContent === label)!,
    stop() {
      unmount(app)
      target.remove()
      vi.unstubAllGlobals()
    }
  }
}
