export interface OutboundAttachment {
  filename: string
  content: string
  contentType: string
}

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

export function encodeBase64(input: Uint8Array | ArrayBuffer): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  let binary = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)))
  }
  return btoa(binary)
}

export async function fileToAttachment(
  file: File | (Blob & { name?: string; type?: string })
): Promise<OutboundAttachment> {
  if (file.size > MAX_ATTACHMENT_BYTES) {
    throw new AttachmentTooLargeError(file)
  }
  const buf = await file.arrayBuffer()
  return {
    filename: (file as File).name || 'file',
    content: encodeBase64(buf),
    contentType: (file as File).type || 'application/octet-stream',
  }
}

export class AttachmentTooLargeError extends Error {
  constructor(readonly file: Blob & { name?: string }) {
    super(`${file.name || 'file'} is ${(file.size / 1024 / 1024).toFixed(1)} MB; the limit is ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`)
    this.name = 'AttachmentTooLargeError'
  }
}

export type AttachmentPreviewKind = 'pdf' | 'image' | 'text' | null

const TEXT_EXTENSIONS = ['txt', 'md', 'csv', 'log', 'json', 'xml', 'yaml', 'yml', 'js', 'ts', 'html', 'css', 'svg']

export function attachmentPreviewKind(att: { filename?: string, contentType?: string }): AttachmentPreviewKind {
  const type = (att.contentType || '').toLowerCase().split(';')[0].trim()
  if (type === 'application/pdf') return 'pdf'
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('text/') || type === 'application/json' || type === 'application/xml' || type === 'application/javascript') return 'text'
  const ext = (att.filename || '').split('.').pop()?.toLowerCase() || ''
  if (TEXT_EXTENSIONS.includes(ext)) return 'text'
  return null
}

const EXTENSION_BY_TYPE: Record<string, string> = {
  'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'text/plain': 'txt'
}

export function decryptedFilename(name: string, contentType: string): string {
  const stripped = (name || '').replace(/\.(?:asc|gpg|pgp)$/i, '') || 'decrypted'
  if (/\.[A-Za-z0-9]{1,8}$/.test(stripped)) return stripped
  const ext = EXTENSION_BY_TYPE[(contentType || '').toLowerCase().split(';')[0].trim()]
  return ext ? `${stripped}.${ext}` : stripped
}
