<script lang="ts">
  import type { Snippet } from 'svelte'
  import Dialog from './Dialog.svelte'

  let { label, confirmLabel, onConfirm, onClose, children }: {
    label: string
    confirmLabel: string
    onConfirm: () => void
    onClose: () => void
    children: Snippet
  } = $props()

  function overWindow(node: HTMLElement) {
    document.body.appendChild(node)
    return () => node.remove()
  }
</script>

<div {@attach overWindow}>
<Dialog {label} {onClose}>
  <div class="confirm-text">{@render children()}</div>
  <div class="actions">
    <button type="button" onclick={onClose}>Cancel</button>
    <button type="button" class="danger" onclick={() => { onConfirm(); onClose() }}>{confirmLabel}</button>
  </div>
</Dialog>
</div>

<style>
  .confirm-text { overflow-wrap: anywhere; line-height: 1.45; }
  .confirm-text :global(p) { margin: 0 0 12px; }
  .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; }
  .actions button {
    min-height: 34px;
    padding: 0 16px;
    border: none;
    border-radius: var(--button-radius, 9px);
    background: color-mix(in srgb, currentColor 10%, transparent);
    color: inherit;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  .actions button:hover { background: color-mix(in srgb, currentColor 15%, transparent); }
  .actions .danger { color: var(--color-danger); }
</style>
