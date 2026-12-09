import { describe, it, expect, vi } from 'vitest'
import { fileSaver, downloadAttachment, AttachmentDownloadError } from '../lib/attachmentDownload'
import { openDownload } from '../lib/shell'

type Call = { cmd: string, args: unknown, options: unknown }
function desktop(answer: (cmd: string, args: unknown) => Promise<unknown>) {
  const calls: Call[] = []
  const win = { __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown, options: unknown) => { calls.push({ cmd, args, options }); return answer(cmd, args) } } } as unknown as Window
  return { win, calls }
}

describe('saving a file in the desktop app', () => {
  it('hands the bytes to the shell as base64 (works on every IPC path), which saves them in Downloads', async () => {
    const { win, calls } = desktop(async () => ({ id: 3, name: 'Grüße (1).pdf' }))
    const saved = await fileSaver(win)(new Blob([new Uint8Array([1, 2, 255])]), 'Grüße.pdf')
    expect(saved).toEqual({ where: 'downloads', id: 3, name: 'Grüße (1).pdf' })
    expect(calls).toEqual([{ cmd: 'save_download', args: { name: 'Grüße.pdf', data: 'AQL/' }, options: undefined }])
  })

  it('a refusal from the shell is an error the reading pane can show', async () => {
    const { win } = desktop(async () => { throw new Error('No space left on device') })
    await expect(fileSaver(win)(new Blob(['x']), 'a.txt')).rejects.toThrow(AttachmentDownloadError)
    await expect(fileSaver(win)(new Blob(['x']), 'a.txt')).rejects.toThrow(/Downloads.*No space left on device/)
  })

  it('downloadAttachment passes on where the file went', async () => {
    const { win } = desktop(async () => ({ id: 0, name: 'plan.pdf' }))
    const res = new Response(new Uint8Array([9]), { status: 200 })
    expect(await downloadAttachment(async () => res, 'plan.pdf', fileSaver(win))).toEqual({ where: 'downloads', id: 0, name: 'plan.pdf' })
  })

  it('Open asks the shell for a file it saved, by id only', async () => {
    const { win, calls } = desktop(async () => null)
    await openDownload(7, win)
    expect(calls).toEqual([{ cmd: 'open_download', args: { id: 7 }, options: undefined }])
  })
})

describe('saving a file in the browser', () => {
  it('without the desktop shell it is an ordinary download', async () => {
    const created: string[] = []
    const clicked: string[] = []
    const win = {
      document,
      URL: { createObjectURL: () => { created.push('blob:x'); return 'blob:x' }, revokeObjectURL: vi.fn() },
    } as unknown as Window
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this.download) })
    expect(await fileSaver(win)(new Blob(['x']), 'a.txt')).toEqual({ where: 'browser' })
    expect(created).toEqual(['blob:x'])
    expect(clicked).toEqual(['a.txt'])
    click.mockRestore()
  })
})
