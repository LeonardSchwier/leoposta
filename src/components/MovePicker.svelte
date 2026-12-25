<script lang="ts">
  import { onMount } from 'svelte'
  import type { Folder } from '../store'
  import { moveTargets } from '../lib/moveTargets'

  let { folders, current, onPick, onClose }: {
    folders: Folder[]
    current: string
    onPick: (path: string) => void
    onClose: () => void
  } = $props()

  let filter = $state('')
  let input: HTMLInputElement | undefined = $state()
  let panel: HTMLDivElement | undefined = $state()
  const targets = $derived(moveTargets(folders, current, filter))

  function pick(path: string) {
    onPick(path)
    onClose()
  }

  const stops = () => [...(panel?.querySelectorAll<HTMLElement>('input, button') ?? [])]

  function move(step: 1 | -1) {
    const list = [input, ...(panel?.querySelectorAll<HTMLElement>('.target') ?? [])]
    const at = list.indexOf(document.activeElement as HTMLElement)
    list[Math.min(Math.max(at + step, 0), list.length - 1)]?.focus()
  }

  function trapTab(e: KeyboardEvent) {
    const all = stops()
    const first = all[0]
    const last = all[all.length - 1]
    const active = document.activeElement
    if (e.shiftKey && (active === first || active === panel)) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus() }
  }

  function onKey(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      move(e.key === 'ArrowDown' ? 1 : -1)
    } else if (e.key === 'Tab') {
      trapTab(e)
    } else if (e.key === 'Enter' && e.target === input) {
      e.preventDefault()
      if (targets.length > 0) pick(targets[0].path)
    }
  }

  onMount(() => {
    const opener = document.activeElement as HTMLElement | null
    input?.focus()
    return () => { if (opener && opener.isConnected && opener !== document.body) opener.focus() }
  })
</script>

<div class="picker-back lp-backdrop" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) onClose() }}>
  <div class="picker lp-dialog" role="dialog" aria-modal="true" aria-label="Move to folder" tabindex="-1" onkeydown={onKey} bind:this={panel}>
    <h3>Move to folder</h3>
    <input bind:this={input} bind:value={filter} placeholder="Filter folders…" aria-label="Filter folders" />
    <ul class="targets">
      {#each targets as t (t.path)}
        <li>
          <button type="button" class="target" style:padding-left="{10 + t.depth * 14}px" title={t.path} onclick={() => pick(t.path)}>
            {t.label}
          </button>
        </li>
      {:else}
        <li class="none">No folder matches</li>
      {/each}
    </ul>
    <div class="actions">
      <button type="button" class="btn-secondary" onclick={onClose}>Cancel</button>
    </div>
  </div>
</div>

<style>
  .picker-back {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.35);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1100;
  }
  .picker {
    width: min(360px, calc(100vw - 32px));
    max-height: min(520px, calc(100vh - 48px));
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 14px;
    background: var(--color-bg);
    color: var(--color-text);
    border: 1px solid var(--color-border);
    border-radius: 12px;
    box-shadow: 0 18px 60px rgba(0, 0, 0, 0.35);
  }
  h3 { margin: 0; font-size: 15px; font-weight: 600; }
  input {
    padding: 6px 10px;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    background: var(--color-surface);
    color: var(--color-text);
    font-size: 13px;
  }
  .targets { list-style: none; margin: 0; padding: 0; overflow-y: auto; flex: 1; }
  .target {
    display: block;
    width: 100%;
    text-align: left;
    padding: 7px 10px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--color-text);
    font-size: 13px;
    cursor: pointer;
  }
  .target:hover, .target:focus-visible { background: var(--color-hover); outline: none; }
  .none { padding: 8px 10px; color: var(--color-text-secondary); font-size: 13px; }
  .actions { display: flex; justify-content: flex-end; }
  .btn-secondary {
    padding: 6px 14px;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    background: transparent;
    color: var(--color-text);
    cursor: pointer;
  }
</style>
