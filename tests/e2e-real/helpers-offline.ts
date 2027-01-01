import { expect, type APIRequestContext } from '@playwright/test'
import { TOKEN } from './fixtures'

const H = { 'x-leoposta-token': TOKEN }

export type OfflineStatus = {
  usage: { total: number, mail: number, index: number, dav: number, folders: { path: string }[] }
  email: string; state: string; folders: number; messages: number; bodies: number; bytes: number; done: boolean; failed: unknown[]; error: string
  dav: { state: string; calendars: number; events: number; books: number; contacts: number; failed: unknown[]; error: string }
  changes: { pending: number; failed: number; failedList: { kind: string; folder: string; uid: number; error: string }[] }
}

export async function offlineStatus(request: APIRequestContext, baseURL: string, email: string): Promise<OfflineStatus> {
  const body = (await (await request.get(`${baseURL}/api/offline/status`, { headers: H })).json()) as { accounts: OfflineStatus[] }
  return body.accounts.find((a) => a.email === email)!
}

export async function copied(request: APIRequestContext, baseURL: string, email: string, messages: number) {
  await expect.poll(async () => {
    const s = await offlineStatus(request, baseURL, email)
    return s.state === 'idle' && s.done && s.messages === messages && s.bodies === messages
  }, { timeout: 30_000 }).toBe(true)
}

export async function davCopied(request: APIRequestContext, baseURL: string, email: string, want: { events: number; contacts: number }) {
  await expect.poll(async () => {
    const s = await offlineStatus(request, baseURL, email)
    return s.dav.state === 'idle' && s.dav.events === want.events && s.dav.contacts === want.contacts
  }, { timeout: 30_000 }).toBe(true)
}

type CopyBoundary = {
  request: APIRequestContext
  base: string
  email: string
  messages: number
  imap: (command: 'stop-imap' | 'start-imap') => void
}

export async function withPreviousCopy<T>(
  boundary: CopyBoundary, change: () => Promise<T>, check: () => Promise<void>
): Promise<T> {
  const { request, base, email, messages, imap } = boundary
  const status = () => offlineStatus(request, base, email)
  const pause = async (paused: boolean) => {
    const response = await request.post(base + '/api/offline/pause', { headers: H, data: { email, paused } })
    expect(response.status()).toBe(200)
    expect(await response.json()).toMatchObject({ paused })
  }
  const idle = async () => {
    let saved = await status()
    if (saved.state !== 'idle') {
      await expect.poll(async () => {
        saved = await status()
        return saved.state
      }, { timeout: 30_000 }).toBe('idle')
    }
    return saved
  }
  const snapshot = {
    paused: 'user', state: 'idle', done: true, messages, bodies: messages, failed: [],
    changes: { pending: 0, failed: 0 }
  }
  expect(await status()).toMatchObject({ paused: '', changes: { pending: 0, failed: 0 } })
  let resumed = false
  try {
    await pause(true)
    let saved = await idle()
    if (!saved.done) {
      await pause(false)
      await copied(request, base, email, messages)
      await pause(true)
      saved = await idle()
    }
    expect(saved).toMatchObject(snapshot)
    const result = await change()
    const refresh = await request.post(base + '/api/offline/sync', { headers: H, data: { email } })
    expect(refresh.status()).toBe(202)
    expect(await refresh.json()).toMatchObject({ started: true })
    expect(await idle()).toMatchObject(snapshot)
    try {
      imap('stop-imap')
      await pause(false)
      expect(await status()).toMatchObject({ paused: '' })
      resumed = true
      await check()
      return result
    } finally {
      imap('start-imap')
    }
  } finally {
    if (!resumed) await pause(false)
  }
}
