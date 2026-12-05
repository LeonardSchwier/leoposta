import type { MailAccount } from '../store'

export const ACTIVE_ACCOUNT_KEY = 'leoposta:activeAccount'

export interface RememberedAccount { id?: string; email?: string }

export interface AccountMemoryServer {
  get: () => Promise<{ email: string | null }>
  put: (email: string) => Promise<unknown>
}

function defaultStorage(): Storage | null {
  try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return null }
}

export function readLocal(storage: Storage | null = defaultStorage()): RememberedAccount | null {
  try {
    const raw = storage?.getItem(ACTIVE_ACCOUNT_KEY)
    if (!raw) return null
    const v = JSON.parse(raw)
    if (!v || typeof v !== 'object') return null
    const out: RememberedAccount = {}
    if (typeof v.id === 'string' && v.id) out.id = v.id
    if (typeof v.email === 'string' && v.email) out.email = v.email
    return out.id || out.email ? out : null
  } catch { return null }
}

export function pickRemembered(accounts: Pick<MailAccount, 'id' | 'email'>[], r: RememberedAccount | null): string | null {
  if (!r) return null
  if (r.id) {
    const byId = accounts.find((a) => a.id === r.id)
    if (byId) return byId.id
  }
  if (r.email) {
    const e = r.email.toLowerCase()
    const byEmail = accounts.find((a) => (a.email || '').toLowerCase() === e)
    if (byEmail) return byEmail.id
  }
  return null
}

export async function rememberedAccountId(
  accounts: Pick<MailAccount, 'id' | 'email'>[],
  server: AccountMemoryServer | null,
  storage: Storage | null = defaultStorage()
): Promise<string | null> {
  const local = pickRemembered(accounts, readLocal(storage))
  if (local) return local
  if (!server || accounts.length < 2) return null
  try {
    const { email } = await server.get()
    return email ? pickRemembered(accounts, { email }) : null
  } catch { return null }
}

export function rememberAccount(
  account: Pick<MailAccount, 'id' | 'email'>,
  server: AccountMemoryServer | null,
  storage: Storage | null = defaultStorage()
): void {
  const prev = readLocal(storage)
  if (prev?.id === account.id && prev?.email === account.email) return
  try { storage?.setItem(ACTIVE_ACCOUNT_KEY, JSON.stringify({ id: account.id, email: account.email })) } catch { }
  server?.put(account.email).catch(() => {})
}
