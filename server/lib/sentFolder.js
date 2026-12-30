const NAMES = new Set(['sent', 'sent items', 'sent messages', 'gesendet', 'gesendete objekte'])

export const isSentName = (name) => NAMES.has(String(name).toLowerCase())

export function sentFolder(boxes) {
  return boxes.find((box) => box.specialUse === '\\Sent') ?? boxes.find((box) => isSentName(box.name || box.path))
}
