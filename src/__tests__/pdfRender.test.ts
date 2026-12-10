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
  it('opens a PDF from bytes only, with XFA scripting and WebAssembly switched off', async () => {
    await renderPdfInto(document.createElement('div'), new ArrayBuffer(8), { width: 400, signal: new AbortController().signal })
    expect(pdfjs.options).toMatchObject({ enableXfa: false, useWasm: false })
    expect(pdfjs.options).not.toHaveProperty('url')
  })

  it('the installed PDF.js has no eval or new Function path for fonts (CVE-2024-4367 was one) and is far past the fixed 4.2.67', async () => {
    const fs = await import('node:fs')
    const { createRequire } = await import('node:module')
    const require = createRequire(import.meta.url)
    const dir = require.resolve('pdfjs-dist/package.json').replace(/package\.json$/, '')
    const version = JSON.parse(fs.readFileSync(`${dir}package.json`, 'utf8')).version as string
    const [major, minor, patch] = version.split('.').map(Number)
    expect(major > 4 || (major === 4 && (minor > 2 || (minor === 2 && patch >= 67))), version).toBe(true)
    for (const file of ['pdf.mjs', 'pdf.worker.mjs']) {
      const code = fs.readFileSync(`${dir}build/${file}`, 'utf8')
      expect(code, file).not.toMatch(/\bnew Function\s*\(|(^|[^.\w])eval\s*\(|isEvalSupported/)
    }
  })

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
