import { LOADED_KEYS } from './loadedFields'

export interface LoadTicket {
  current(): boolean
  finish(): void
}

export interface ListLoads {
  begin(opts?: { foreground?: boolean, paging?: boolean }): LoadTicket
  deferRefresh(refresh: () => void): boolean
}

export function createListLoads(setLoading: (on: boolean) => void): ListLoads {
  let seq = 0
  let paging = false
  let deferred: (() => void) | undefined
  return {
    deferRefresh(refresh) {
      if (!paging) return false
      deferred = refresh
      return true
    },
    begin({ foreground = false, paging: nextPage = false } = {}) {
      const mine = ++seq
      let done = false
      paging = nextPage
      if (!paging) deferred = undefined
      if (foreground) setLoading(true)
      return {
        current: () => mine === seq,
        finish() {
          if (done || mine !== seq) return
          done = true
          paging = false
          const refresh = deferred
          deferred = undefined
          setLoading(false)
          if (mine === seq) refresh?.()
        },
      }
    },
  }
}


interface ListMessage {
  id: string
  body?: string
  bodyHtml?: string
  pgp?: unknown
  attachments?: unknown
  cc?: unknown
  bcc?: unknown
  replyTo?: unknown
  messageId?: unknown
  references?: unknown
  unsubscribe?: unknown
  auth?: unknown
  invitation?: unknown
  events?: unknown
  bodyLoaded?: boolean
  loadError?: string
}

function copyField<M, K extends keyof M>(to: M, from: M, k: K) {
  if (from[k] !== undefined) to[k] = from[k]
}

export function mergeRefreshed<M extends ListMessage>(previous: readonly M[], fresh: readonly M[]): M[] {
  const loaded = new Map(previous.filter((m) => (m.body || m.bodyHtml || m.pgp || m.bodyLoaded) && !m.loadError).map((m) => [m.id, m]))
  return fresh.map((m) => {
    const old = loaded.get(m.id)
    if (!old) return m
    const merged: M = { ...m }
    for (const k of LOADED_KEYS) copyField(merged, old, k)
    return merged
  })
}

interface Paged { id: string, offlinePageDate?: string, outside?: boolean }

function comparePageKeys(a: Paged, b: Paged) {
  if (a.offlinePageDate !== undefined && b.offlinePageDate !== undefined && a.offlinePageDate !== b.offlinePageDate) {
    return a.offlinePageDate < b.offlinePageDate ? -1 : 1
  }
  return parseInt(a.id, 10) - parseInt(b.id, 10)
}

export function appendPage<M extends Paged>(list: readonly M[], page: readonly M[]): M[] {
  const have = new Set(list.map((m) => m.id))
  return [...list, ...page.filter((m) => !have.has(m.id))]
}

export function appendNextPage<M extends Paged & { outside?: boolean }>(list: readonly M[], page: readonly M[], acting: Pick<ReadonlySet<string>, 'has'>): M[] {
  const settled = mergeRefreshed(list.filter((m) => m.outside), page.filter((m) => !acting.has(m.id)))
  const coming = new Set(settled.map((m) => m.id))
  return appendPage(list.filter((m) => !(m.outside && coming.has(m.id))), settled)
}

export function keepOlderPages<M extends Paged>(
  previous: readonly M[], refreshed: readonly M[], total: number, ascending = false, previousTotal?: number
): M[] {
  if (refreshed.length === 0 || refreshed.length >= total) return [...refreshed]
  if (!ascending && previousTotal !== undefined && !refreshed[0].offlinePageDate) {
    const newest = previous.reduce((high, m) => m.outside ? high : Math.max(high, Number(m.id)), 0)
    const arrivals = refreshed.filter(m => Number(m.id) > newest).length
    if (arrivals === refreshed.length || arrivals !== total - previousTotal) return [...refreshed]
  }
  const after = (a: M, b: M) => ascending ? comparePageKeys(a, b) > 0 : comparePageKeys(a, b) < 0
  const boundary = refreshed.reduce((last, row) => after(row, last) ? row : last)
  const have = new Set(refreshed.map((m) => m.id))
  const older = previous.filter((m) => !have.has(m.id) && after(m, boundary))
  return refreshed.length + older.length <= total ? [...refreshed, ...older] : [...refreshed]
}
