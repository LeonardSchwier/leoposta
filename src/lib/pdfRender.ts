export const MAX_PDF_PAGES = 50
const MAX_CANVAS_PIXELS = 16_000_000

type PdfJs = typeof import('pdfjs-dist')
let loading: Promise<PdfJs> | null = null

function loadPdfJs(): Promise<PdfJs> {
  loading ??= (async () => {
    const [pdfjs, worker] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url')
    ])
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default
    return pdfjs
  })().catch((e) => {
    loading = null
    throw e
  })
  return loading
}

export async function renderPdfInto(
  container: HTMLElement,
  data: ArrayBuffer,
  { width, signal }: { width: number, signal: AbortSignal }
): Promise<{ pages: number, shown: number }> {
  const pdfjs = await loadPdfJs()
  const task = pdfjs.getDocument({ data: new Uint8Array(data), useWasm: false, enableXfa: false })
  let freed = false
  const free = () => {
    if (freed) return
    freed = true
    void task.destroy()
  }
  if (signal.aborted) free()
  else signal.addEventListener('abort', free, { once: true })
  try {
    const doc = await task.promise
    const shown = Math.min(doc.numPages, MAX_PDF_PAGES)
    const ratio = window.devicePixelRatio || 1
    for (let n = 1; n <= shown && !signal.aborted; n++) {
      const page = await doc.getPage(n)
      const cssScale = width / page.getViewport({ scale: 1 }).width
      let viewport = page.getViewport({ scale: cssScale * ratio })
      const pixels = viewport.width * viewport.height
      if (pixels > MAX_CANVAS_PIXELS) viewport = page.getViewport({ scale: cssScale * ratio * Math.sqrt(MAX_CANVAS_PIXELS / pixels) })
      const canvas = document.createElement('canvas')
      canvas.className = 'pdf-page'
      canvas.width = Math.floor(viewport.width)
      canvas.height = Math.floor(viewport.height)
      canvas.style.width = `${Math.floor(width)}px`
      canvas.setAttribute('role', 'img')
      canvas.setAttribute('aria-label', `Page ${n} of ${doc.numPages}`)
      container.appendChild(canvas)
      await page.render({ canvas, viewport }).promise
      page.cleanup()
    }
    return { pages: doc.numPages, shown }
  } catch (e) {
    free()
    throw e
  }
}
