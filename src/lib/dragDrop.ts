export const MESSAGE_DND_MIME = 'application/x-leoposta-message-ids'

export function messageDragIds(selectedIds: string[], messageId: string): string[] {
  if (selectedIds.length > 0 && selectedIds.includes(messageId)) return [...selectedIds]
  return [messageId]
}

export function encodeDragIds(ids: string[]): string {
  return JSON.stringify(ids)
}

export function decodeDragIds(getData: (mime: string) => string): string[] | null {
  const raw = getData(MESSAGE_DND_MIME) || getData('text/plain')
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      const ids = parsed.filter((x): x is string => typeof x === 'string' && x.length > 0)
      return ids.length > 0 ? ids : null
    }
    if (typeof parsed === 'string' && parsed.length > 0) return [parsed]
    if (typeof parsed === 'number' && Number.isFinite(parsed)) return [String(parsed)]
    return null
  } catch {
    return raw.trim().length > 0 ? [raw.trim()] : null
  }
}
