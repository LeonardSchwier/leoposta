<script lang="ts">
  // The pages of a PDF in the attachment preview, drawn by PDF.js
  // (lib/pdfRender.ts). Closing the preview stops the rendering.
  import { renderPdfInto, MAX_PDF_PAGES } from '../lib/pdfRender'

  let { data, title }: { data: Blob, title: string } = $props()

  let pagesEl = $state<HTMLDivElement | null>(null)
  let status = $state<'loading' | 'done' | 'error'>('loading')
  let pages = $state(0)
  let shown = $state(0)

  $effect(() => {
    const el = pagesEl
    const blob = data
    if (!el) return
    const ctrl = new AbortController()
    status = 'loading'
    el.replaceChildren()
    ;(async () => {
      try {
        const r = await renderPdfInto(el, await blob.arrayBuffer(), { width: Math.max(200, el.clientWidth - 32), signal: ctrl.signal })
        if (ctrl.signal.aborted) return
        pages = r.pages
        shown = r.shown
        status = 'done'
      } catch {
        if (!ctrl.signal.aborted) status = 'error'
      }
    })()
    return () => ctrl.abort()
  })
</script>

<div class="pdf-preview" aria-label={title}>
  {#if status === 'loading'}<p class="preview-note" aria-busy="true">Loading PDF…</p>{/if}
  {#if status === 'error'}<p class="preview-note" role="alert">This PDF could not be shown. Use Download to open it in another app.</p>{/if}
  <div class="pdf-pages" bind:this={pagesEl}></div>
  {#if status === 'done' && pages > shown}
    <p class="preview-note">Showing the first {MAX_PDF_PAGES} of {pages} pages. Use Download for the whole document.</p>
  {/if}
</div>

<style>
  .pdf-preview { display: flex; flex-direction: column; align-items: center; width: 100%; height: 100%; overflow: auto; background: var(--color-bg-secondary, #525659); }
  .pdf-pages { display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 16px; width: 100%; box-sizing: border-box; }
  .pdf-pages :global(canvas.pdf-page) { background: #fff; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3); max-width: 100%; height: auto; }
  .preview-note { padding: 12px 16px; font-size: 13px; color: var(--color-text-secondary); }
</style>
