// Drag & drop of message rows onto sidebar folders.
// The payload is a JSON array of message ids under a custom MIME type,
// with text/plain as fallback (single id).

export const MESSAGE_DND_MIME = 'application/x-leoposta-message-ids'

// Which ids a drag started on `messageId` should carry: the whole current
// multi-selection when the dragged row is part of it, otherwise just the row.
export function messageDragIds(selectedIds: string[], messageId: string): string[] {
  if (selectedIds.length > 0 && selectedIds.includes(messageId)) return [...selectedIds]
  return [messageId]
}

export function encodeDragIds(ids: string[]): string {
  return JSON.stringify(ids)
}

// `getData` is a DataTransfer-like reader so this stays unit-testable.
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
    // Not JSON — treat as a single plain-text id.
    return raw.trim().length > 0 ? [raw.trim()] : null
  }
}
