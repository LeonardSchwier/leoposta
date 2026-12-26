import { fileSaver, type Saver } from './attachmentDownload'
import { desktopSaveDeps, folderLabel } from './saveRequest'

const MAX_NAME_BYTES = 190

export function exportFileName(name: string, extension: 'ics' | 'vcf'): string {
  const safe = name.replace(/[\u0000-\u001f\\/:*?"<>|]+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '')
  let kept = ''
  for (const char of safe) {
    if (new TextEncoder().encode(kept + char).length > MAX_NAME_BYTES) break
    kept += char
  }
  return `${kept || 'export'}.${extension}`
}

export async function exportCollection(
  fetchFile: () => Promise<Response>,
  filename: string,
  save: Saver = fileSaver(window, desktopSaveDeps)
): Promise<string> {
  let res: Response
  try {
    res = await fetchFile()
  } catch {
    throw new Error('Export failed: the server cannot be reached')
  }
  if (!res.ok) {
    const detail: { error?: string } | null = await res.json().catch(() => null)
    throw new Error(`Export failed: ${detail?.error || res.status}`)
  }
  const saved = await save(await res.blob(), filename)
  return saved.where === 'downloads' ? `Saved “${saved.name}” to ${folderLabel(saved.folder)}` : ''
}
