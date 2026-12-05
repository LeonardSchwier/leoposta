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
  if (status === 401) return 'Not authorised to download this attachment.'
  return 'The attachment could not be downloaded.'
}

interface BrowserDeps {
  doc: Document
  urlApi: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>
  schedule: (fn: () => void, ms: number) => unknown
}

const REVOKE_AFTER_MS = 30_000

export function saveBlob(
  blob: Blob,
  filename: string,
  deps: BrowserDeps = { doc: document, urlApi: URL, schedule: (fn, ms) => setTimeout(fn, ms) },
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

export async function downloadAttachment(
  fetchBytes: () => Promise<Response>,
  filename: string,
  save: (blob: Blob, filename: string) => void = saveBlob,
): Promise<void> {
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
  save(new Blob([bytes], { type: 'application/octet-stream' }), filename || 'attachment')
}
