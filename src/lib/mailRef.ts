const SEPARATOR = '~'

export const rowId = (uid: string, email: string) => (email ? `${uid}${SEPARATOR}${email}` : uid)

export function ownerOf(id: string): string {
  const at = id.indexOf(SEPARATOR)
  return at < 0 ? '' : id.slice(at + 1)
}

export function uidOf(id: string): string {
  const at = id.indexOf(SEPARATOR)
  return at < 0 ? id : id.slice(0, at)
}

export const sameOwner = (ids: string[]) => new Set(ids.map(ownerOf)).size < 2
