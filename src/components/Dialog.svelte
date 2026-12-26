<script lang="ts">
  import { onMount, type Snippet } from 'svelte'
  import Icon from './Icon.svelte'

  let { label, onClose, children, showTitle = true, wide = false, class: klass = '' }: {
    label: string
    onClose: () => void
    children: Snippet
    showTitle?: boolean
    wide?: boolean
    class?: string
  } = $props()

  let panel: HTMLDivElement | undefined = $state()

  const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

  function onKeydown(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
      return
    }
    if (e.key !== 'Tab' || !panel) return
    const stops = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)]
    if (stops.length === 0) { e.preventDefault(); return }
    const first = stops[0]
    const last = stops[stops.length - 1]
    const active = document.activeElement
    if (e.shiftKey && (active === first || active === panel)) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus() }
  }

  const opener = document.activeElement as HTMLElement | null

  onMount(() => {
    if (!panel?.contains(document.activeElement)) panel?.focus()
    return () => { if (opener && opener.isConnected && opener !== document.body) opener.focus() }
  })
</script>

<div class="dialog-back lp-backdrop" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) onClose() }} onkeydown={onKeydown}>
  <div class="app-dialog lp-dialog {klass}" class:wide role="dialog" aria-modal="true" aria-label={label} tabindex="-1" bind:this={panel}>
    <header class="dialog-header">
      <span class="dialog-title">{showTitle ? label : ''}</span>
      <button type="button" class="dialog-close" aria-label="Close" title="Close" onclick={onClose}><Icon name="close" /></button>
    </header>
    <div class="dialog-body">{@render children()}</div>
  </div>
</div>

<style>
  .dialog-back {
    position: fixed;
    inset: 0;
    z-index: 260;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: rgb(0 0 6 / 0.25);
  }
  .app-dialog {
    display: flex;
    flex-direction: column;
    width: min(560px, 100%);
    max-height: min(720px, 100%);
    overflow: hidden;
    background: var(--dialog-bg-color, var(--color-bg));
    color: var(--color-text);
    border-radius: var(--dialog-radius, 14px);
    box-shadow: var(--dialog-shadow, 0 18px 60px rgba(0, 0, 0, 0.35)), inset 0 0 0 1px rgb(255 255 255 / 0.07);
  }
  .app-dialog.wide { width: min(760px, 100%); }
  .app-dialog:focus { outline: none; }
  .dialog-header {
    display: flex;
    align-items: center;
    flex: none;
    height: 46px;
    padding: 6px 7px;
    box-sizing: border-box;
  }
  .dialog-title {
    flex: 1;
    text-align: center;
    font-weight: 700;
    padding-left: 34px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dialog-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    margin: 0 5px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: color-mix(in srgb, currentColor 10%, transparent);
    color: inherit;
    cursor: pointer;
  }
  .dialog-close:hover { background: color-mix(in srgb, currentColor 15%, transparent); }
  .dialog-close:active { background: color-mix(in srgb, currentColor 30%, transparent); }
  .dialog-body {
    overflow-y: auto;
    padding: 0 24px 24px;
  }
</style>
