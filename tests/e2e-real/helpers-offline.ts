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
