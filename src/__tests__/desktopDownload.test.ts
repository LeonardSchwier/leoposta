import { describe, it, expect, vi } from 'vitest'
import { fileSaver, downloadAttachment, AttachmentDownloadError, type SaveChoice } from '../lib/attachmentDownload'
import { openDownload } from '../lib/shell'

type Call = { cmd: string, args: unknown, options: unknown }
function desktop(answer: (cmd: string, args: unknown) => Promise<unknown>) {
  const calls: Call[] = []
  const win = { __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown, options: unknown) => { calls.push({ cmd, args, options }); return answer(cmd, args) } } } as unknown as Window
  return { win, calls }
}

const quiet = { prefs: () => ({ downloadAsk: false, downloadDir: '' }), ask: async () => null, remember: async () => {} }

describe('asking where to save in the desktop app', () => {
  it('asks with the file name and the remembered folder, then saves into the chosen folder', async () => {
    const { win, calls } = desktop(async () => ({ id: 1, name: 'plan.pdf', folder: '/srv/files/Invoices' }))
    const asked: [string, string][] = []
    const saver = fileSaver(win, { prefs: () => ({ downloadAsk: true, downloadDir: '/srv/files' }), ask: async (name, dir) => { asked.push([name, dir]); return { dir: '/srv/files/Invoices', remember: false } }, remember: async () => { throw new Error('must not remember') } })
    expect(await saver(new Blob(['x']), 'plan.pdf')).toEqual({ where: 'downloads', id: 1, name: 'plan.pdf', folder: '/srv/files/Invoices' })
    expect(asked).toEqual([['plan.pdf', '/srv/files']])
    expect(calls.map((c) => c.args)).toEqual([{ name: 'plan.pdf', data: 'eA==', dir: '/srv/files/Invoices' }])
  })

  it('Remember stores the folder and stops asking before the file is saved', async () => {
    const order: string[] = []
    const { win } = desktop(async () => { order.push('save'); return { id: 2, name: 'a.txt', folder: '/srv/files' } })
    const remembered: string[] = []
    const choice: SaveChoice = { dir: '/srv/files', remember: true }
    await fileSaver(win, { prefs: () => ({ downloadAsk: true, downloadDir: '' }), ask: async () => choice, remember: async (dir) => { order.push('remember'); remembered.push(dir) } })(new Blob(['x']), 'a.txt')
    expect(remembered).toEqual(['/srv/files'])
    expect(order).toEqual(['remember', 'save'])
  })

  it('Cancel saves nothing and says so', async () => {
    const { win, calls } = desktop(async () => ({ id: 0, name: 'x', folder: '' }))
    expect(await fileSaver(win, { ...quiet, prefs: () => ({ downloadAsk: true, downloadDir: '' }) })(new Blob(['x']), 'a.txt')).toEqual({ where: 'cancelled' })
    expect(calls).toEqual([])
  })

  it('without asking it saves into the remembered folder, or Downloads when there is none', async () => {
    const { win, calls } = desktop(async () => ({ id: 0, name: 'a.txt', folder: '/x' }))
    await fileSaver(win, { ...quiet, prefs: () => ({ downloadAsk: false, downloadDir: '/srv/files' }) })(new Blob(['x']), 'a.txt')
    await fileSaver(win, quiet)(new Blob(['x']), 'a.txt')
    expect(calls.map((c) => (c.args as { dir: unknown }).dir)).toEqual(['/srv/files', null])
  })
})

describe('saving a file in the desktop app', () => {
  it('hands the bytes to the shell as base64 (works on every IPC path), which saves them in Downloads', async () => {
    const { win, calls } = desktop(async () => ({ id: 3, name: 'Grüße (1).pdf', folder: '/home/erika/Downloads' }))
    const saved = await fileSaver(win, quiet)(new Blob([new Uint8Array([1, 2, 255])]), 'Grüße.pdf')
    expect(saved).toEqual({ where: 'downloads', id: 3, name: 'Grüße (1).pdf', folder: '/home/erika/Downloads' })
    expect(calls).toEqual([{ cmd: 'save_download', args: { name: 'Grüße.pdf', data: 'AQL/', dir: null }, options: undefined }])
  })

  it('a refusal from the shell is an error the reading pane can show', async () => {
    const { win } = desktop(async () => { throw new Error('No space left on device') })
    await expect(fileSaver(win, quiet)(new Blob(['x']), 'a.txt')).rejects.toThrow(AttachmentDownloadError)
    await expect(fileSaver(win, quiet)(new Blob(['x']), 'a.txt')).rejects.toThrow(/Could not save "a.txt": No space left on device/)
  })

  it('downloadAttachment passes on where the file went', async () => {
    const { win } = desktop(async () => ({ id: 0, name: 'plan.pdf', folder: '/d' }))
    const res = new Response(new Uint8Array([9]), { status: 200 })
    expect(await downloadAttachment(async () => res, 'plan.pdf', fileSaver(win, quiet))).toEqual({ where: 'downloads', id: 0, name: 'plan.pdf', folder: '/d' })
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

describe('the save question', () => {
  it('waits for the answer, and a second question cancels the first', async () => {
    const { askWhereToSave, saveRequest, folderLabel } = await import('../lib/saveRequest')
    const { get } = await import('svelte/store')
    const first = askWhereToSave('a.pdf', '')
    expect(get(saveRequest)).toMatchObject({ filename: 'a.pdf', dir: '' })
    const second = askWhereToSave('b.pdf', '/srv/files')
    expect(await first).toBeNull()
    get(saveRequest)!.answer({ dir: '/srv/files/Invoices', remember: true })
    expect(await second).toEqual({ dir: '/srv/files/Invoices', remember: true })
    expect(get(saveRequest)).toBeNull()
    expect([folderLabel(''), folderLabel('/srv/files/Invoices/'), folderLabel('C:\\Users\\Erika\\Desktop')]).toEqual(['Downloads', 'Invoices', 'Desktop'])
  })
})
