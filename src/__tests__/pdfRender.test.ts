// @vitest-environment jsdom
// lib/pdfRender: the PDF.js document is freed when the preview closes (the
// signal aborts), also after it was drawn, exactly once; a PDF that cannot be
// read rejects and is freed; WebAssembly and XFA stay off.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const pdfjs = vi.hoisted(() => ({ destroyed: 0, options: null as Record<string, unknown> | null, fail: false, pages: 2 }))
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '/assets/pdf.worker.min.mjs' }))
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: (options: Record<string, unknown>) => {
    pdfjs.options = options
    const page = {
      getViewport: ({ scale }: { scale: number }) => ({ width: 200 * scale, height: 200 * scale }),
      render: () => ({ promise: Promise.resolve() }),
      cleanup: () => {}
    }
    return {
      promise: pdfjs.fail ? Promise.reject(new Error('Invalid PDF structure')) : Promise.resolve({ numPages: pdfjs.pages, getPage: async () => page }),
      destroy: async () => { pdfjs.destroyed++ }
    }
  }
}))
import { renderPdfInto } from '../lib/pdfRender'

beforeEach(() => { pdfjs.destroyed = 0; pdfjs.fail = false; pdfjs.pages = 2 })

describe('renderPdfInto', () => {
  it('draws one canvas per page, then frees the document once when the preview closes', async () => {
    const el = document.createElement('div')
    const ctrl = new AbortController()
    const r = await renderPdfInto(el, new ArrayBuffer(8), { width: 400, signal: ctrl.signal })
    expect(r).toEqual({ pages: 2, shown: 2 })
    expect(el.querySelectorAll('canvas.pdf-page')).toHaveLength(2)
    expect(pdfjs.options).toMatchObject({ useWasm: false, enableXfa: false })
    expect(pdfjs.destroyed).toBe(0)
    ctrl.abort()
    ctrl.abort()
    expect(pdfjs.destroyed).toBe(1)
  })

  it('an unreadable PDF rejects and is freed', async () => {
    pdfjs.fail = true
    await expect(renderPdfInto(document.createElement('div'), new ArrayBuffer(8), { width: 400, signal: new AbortController().signal })).rejects.toThrow('Invalid PDF structure')
    expect(pdfjs.destroyed).toBe(1)
  })

  it('aborted while drawing: stops and frees the document once', async () => {
    pdfjs.pages = 5
    const el = document.createElement('div')
    const ctrl = new AbortController()
    const p = renderPdfInto(el, new ArrayBuffer(8), { width: 400, signal: ctrl.signal })
    ctrl.abort()
    await p.catch(() => {})
    expect(el.querySelectorAll('canvas.pdf-page').length).toBeLessThan(5)
    expect(pdfjs.destroyed).toBe(1)
  })
})
