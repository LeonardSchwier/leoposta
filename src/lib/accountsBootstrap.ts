import { AccountAPI } from '../api'
import { setAccounts, store, type MailAccount } from '../store'
import { rememberAccount, rememberedAccountId, type AccountMemoryServer } from './activeAccountMemory'

type AccountsApi = Pick<typeof AccountAPI, 'list'> & Partial<Pick<typeof AccountAPI, 'getActive' | 'setActive'>>

function memoryServer(api: AccountsApi): AccountMemoryServer | null {
  return api.getActive && api.setActive ? { get: api.getActive, put: api.setActive } : null
}

export async function loadAccounts(api: AccountsApi = AccountAPI, storage?: Storage | null): Promise<{ accounts: MailAccount[], reachable: boolean }> {
  try {
    const list = await api.list()
    const accounts: MailAccount[] = Array.isArray(list) ? list : []
    setAccounts(accounts, await rememberedAccountId(accounts, memoryServer(api), storage))
    return { accounts, reachable: true }
  } catch {
    return { accounts: [], reachable: false }
  }
}

export async function loadAccountsIntoStore(api: AccountsApi = AccountAPI): Promise<MailAccount[]> {
  return (await loadAccounts(api)).accounts
}

export function rememberActiveAccount(api: AccountsApi = AccountAPI, storage?: Storage | null): () => void {
  const server = memoryServer(api)
  let last = ''
  return store.subscribe((s) => {
    const active = s.accounts.find((a) => a.id === s.activeAccountId)
    if (!active || `${active.id}\u0000${active.email}` === last) return
    last = `${active.id}\u0000${active.email}`
    rememberAccount(active, server, storage)
  })
}
