import type { Folder } from '../store'

export function specialFolderPath(
  folders: ReadonlyArray<Folder>,
  specialUse: string,
  fallback: string,
): string {
  return folders.find((f) => f.specialUse === specialUse)?.id ?? fallback
}
