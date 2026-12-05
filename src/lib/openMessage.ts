import type { MailMessage } from '../store'

export type LoadedFields = Pick<MailMessage, 'body' | 'bodyHtml' | 'pgp' | 'attachments' | 'cc' | 'bcc' | 'bodyLoaded' | 'loadError'>

export interface OpenMessageDeps {
  fetchMessage: (id: string, folder: string) => Promise<any>
  context: () => { activeFolder: string; activeAccountId: string | null }
  update: (id: string, patch: Partial<MailMessage>) => void
  cachePut?: (folder: string, id: string, message: any) => Promise<void>
  cacheGet?: (folder: string, id: string) => Promise<any | undefined>
  onGone: (id: string) => void
}

function loadedFields(data: any): LoadedFields {
  return {
    body: data.body ?? '',
    bodyHtml: data.bodyHtml ?? '',
    pgp: data.pgp ?? undefined,
    attachments: data.attachments ?? [],
    cc: data.cc,
    bcc: data.bcc,
    bodyLoaded: true,
    loadError: undefined
  }
}

export async function loadMessageBody(id: string, deps: OpenMessageDeps): Promise<void> {
  const { activeFolder, activeAccountId } = deps.context()
  const asked = { activeFolder, activeAccountId }
  const stillCurrent = () => {
    const now = deps.context()
    return now.activeFolder === asked.activeFolder && now.activeAccountId === asked.activeAccountId
  }
  const folder = asked.activeFolder
  try {
    const data = await deps.fetchMessage(id, folder)
    if (!data || !stillCurrent()) return
    deps.cachePut?.(folder, id, data).catch(() => {})
    deps.update(id, { ...loadedFields(data), ...(Array.isArray(data.flags) ? { flags: data.flags } : {}) })
  } catch (e) {
    if (!stillCurrent()) return
    const status = (e as { status?: number })?.status
    if (status === 404) { deps.onGone(id); return }
    const cached = await deps.cacheGet?.(folder, id).catch(() => undefined)
    if (!stillCurrent()) return
    if (cached?.full && cached.message) {
      deps.update(id, loadedFields(cached.message))
      return
    }
    deps.update(id, {
      bodyLoaded: true,
      loadError: `The message could not be loaded: ${e instanceof Error ? e.message : String(e)}`
    })
  }
}

export function keepLoadedBodies(previous: MailMessage[], next: MailMessage[]): MailMessage[] {
  const loaded = new Map<string, MailMessage>()
  for (const m of previous) if (m.bodyLoaded && !m.loadError) loaded.set(`${m.folder}\u0000${m.id}`, m)
  if (loaded.size === 0) return next
  return next.map((m) => {
    const old = loaded.get(`${m.folder}\u0000${m.id}`)
    if (!old) return m
    return { ...m, body: old.body, bodyHtml: old.bodyHtml, pgp: old.pgp, attachments: old.attachments, cc: old.cc, bcc: old.bcc, bodyLoaded: true }
  })
}
