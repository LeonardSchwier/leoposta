import { LOADED_KEYS } from './loadedFields'

export interface LoadTicket {
  current(): boolean
  finish(): void
}

export interface ListLoads {
  begin(opts?: { foreground?: boolean }): LoadTicket
}

export function createListLoads(setLoading: (on: boolean) => void): ListLoads {
  let seq = 0
  return {
    begin({ foreground = false } = {}) {
      const mine = ++seq
      let done = false
      if (foreground) setLoading(true)
      return {
        current: () => mine === seq,
        finish() {
          if (done) return
          done = true
          if (mine === seq) setLoading(false)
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

interface Paged { id: string }

export function appendPage<M extends Paged>(list: readonly M[], page: readonly M[]): M[] {
  const have = new Set(list.map((m) => m.id))
  return [...list, ...page.filter((m) => !have.has(m.id))]
}

export function appendNextPage<M extends Paged & { outside?: boolean }>(list: readonly M[], page: readonly M[], acting: ReadonlySet<string>): M[] {
  const settled = page.filter((m) => !acting.has(m.id))
  const coming = new Set(settled.map((m) => m.id))
  return appendPage(list.filter((m) => !(m.outside && coming.has(m.id))), settled)
}

export function keepOlderPages<M extends Paged>(previous: readonly M[], refreshed: readonly M[], total: number, ascending = false): M[] {
  if (refreshed.length === 0 || refreshed.length >= total) return [...refreshed]
  const boundary = (ascending ? Math.max : Math.min)(...refreshed.map((m) => parseInt(m.id, 10)))
  const have = new Set(refreshed.map((m) => m.id))
  return [...refreshed, ...previous.filter((m) => !have.has(m.id) && (ascending ? parseInt(m.id, 10) > boundary : parseInt(m.id, 10) < boundary))]
}
