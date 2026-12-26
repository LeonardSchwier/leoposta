import { fileSaver, type Saver } from './attachmentDownload'
import { desktopSaveDeps, folderLabel } from './saveRequest'

export function exportFileName(name: string, extension: 'ics' | 'vcf'): string {
  const safe = name.replace(/[\u0000-\u001f\\/:*?"<>|]+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 100)
  return `${safe || 'export'}.${extension}`
}

export async function exportCollection(
  fetchFile: () => Promise<Response>,
  filename: string,
  save: Saver = fileSaver(window, desktopSaveDeps)
): Promise<string> {
  const res = await fetchFile()
  if (!res.ok) {
    const detail: { error?: string } | null = await res.json().catch(() => null)
    throw new Error(`Export failed: ${detail?.error || res.status}`)
  }
  const saved = await save(await res.blob(), filename)
  return saved.where === 'downloads' ? `Saved “${saved.name}” to ${folderLabel(saved.folder)}` : ''
}
