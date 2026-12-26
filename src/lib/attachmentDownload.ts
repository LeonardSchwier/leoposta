import { after } from './debounce'
import { saveToDownloads, tauriInvoke } from './shell'

export class AttachmentDownloadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AttachmentDownloadError'
  }
}

export function attachmentPath(messageId: string, attachmentId: string, folder: string): string {
  return (
    `/api/message/${encodeURIComponent(messageId)}` +
    `/attachment/${encodeURIComponent(attachmentId)}` +
    `?folder=${encodeURIComponent(folder)}`
  )
}

export function decryptedAttachmentPath(
  messageId: string,
  attachmentId: string,
  folder: string,
  { info = false, part }: { info?: boolean, part?: string } = {}
): string {
  return (
    `/api/message/${encodeURIComponent(messageId)}` +
    `/attachment/${encodeURIComponent(attachmentId)}/decrypted${info ? '/info' : ''}` +
    `?folder=${encodeURIComponent(folder)}` +
    (part !== undefined ? `&part=${encodeURIComponent(part)}` : '')
  )
}

function explain(status: number, code: unknown): string {
  if (status === 404 || code === 'attachment_not_found' || code === 'message_not_found') {
    return 'This attachment is no longer on the server.'
  }
  if (code === 'pgp_locked' || code === 'smime_locked') return 'Your private key is locked again. Open the message anew and enter its passphrase.'
  if (status === 401) return 'Not authorised to download this attachment.'
  return 'The attachment could not be downloaded.'
}

interface BrowserDeps {
  doc: Document
  urlApi: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>
  schedule: (fn: () => void, ms: number) => unknown
}

const REVOKE_AFTER_MS = 30_000

function browserDeps(win: Window): BrowserDeps {
  return { doc: win.document, urlApi: (win as Window & { URL: typeof URL }).URL ?? URL, schedule: (fn, ms) => after(ms, fn) }
}

export function saveBlob(
  blob: Blob,
  filename: string,
  deps: BrowserDeps = browserDeps(window),
): void {
  const { doc, urlApi, schedule } = deps
  const url = urlApi.createObjectURL(blob)
  const a = doc.createElement('a')
  a.href = url
  a.download = filename
  doc.body.appendChild(a)
  a.click()
  doc.body.removeChild(a)
  schedule(() => urlApi.revokeObjectURL(url), REVOKE_AFTER_MS)
}

export type Saved = { where: 'browser' } | { where: 'cancelled' } | { where: 'downloads', id: number, name: string, folder: string }
export type Saver = (blob: Blob, filename: string) => Promise<Saved>

export interface SaveChoice { dir: string, remember: boolean }
export interface SaveDeps {
  prefs: () => { downloadAsk: boolean, downloadDir: string }
  ask: (filename: string, dir: string) => Promise<SaveChoice | null>
  remember: (dir: string) => Promise<void>
}

const NO_ASK: SaveDeps = { prefs: () => ({ downloadAsk: false, downloadDir: '' }), ask: async () => null, remember: async () => {} }

export function fileSaver(win: Window = window, deps: SaveDeps = NO_ASK): Saver {
  if (!tauriInvoke(win)) {
    return async (blob, filename) => {
      saveBlob(blob, filename, browserDeps(win))
      return { where: 'browser' }
    }
  }
  return async (blob, filename) => {
    const { downloadAsk, downloadDir } = deps.prefs()
    let dir = downloadDir
    if (downloadAsk) {
      const choice = await deps.ask(filename, downloadDir)
      if (!choice) return { where: 'cancelled' }
      dir = choice.dir
      if (choice.remember) await deps.remember(dir)
    }
    try {
      const saved = await saveToDownloads(blob, filename, win, dir || null)
      return { where: 'downloads', ...saved }
    } catch (e) {
      throw new AttachmentDownloadError(`Could not save "${filename}": ${e instanceof Error ? e.message : String(e)}`)
    }
  }
}

export async function downloadAttachment(
  fetchBytes: () => Promise<Response>,
  filename: string,
  save: Saver = fileSaver(),
): Promise<Saved> {
  let res: Response
  try {
    res = await fetchBytes()
  } catch {
    throw new AttachmentDownloadError('Could not reach the server to download the attachment.')
  }
  if (!res.ok) {
    const detail = await res.json().catch(() => null)
    throw new AttachmentDownloadError(explain(res.status, detail?.error))
  }
  const bytes = await res.arrayBuffer()
  return save(new Blob([bytes], { type: 'application/octet-stream' }), filename || 'attachment')
}
