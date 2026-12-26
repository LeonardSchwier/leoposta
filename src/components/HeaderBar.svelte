<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { Attachment } from 'svelte/attachments'
  import WindowControls from './WindowControls.svelte'
  import ContextMenu from './ContextMenu.svelte'
  import { attachTitlebar } from '../lib/windowDrag'
  import { shellState, windowControlsReady, windowAction } from '../lib/shell'

  let {
    start,
    title,
    end,
    controlsStart = false,
    controlsEnd = false,
    label = 'Header bar',
    class: klass = '',
    strip,
  }: {
    start?: Snippet
    title?: Snippet
    end?: Snippet
    controlsStart?: boolean
    controlsEnd?: boolean
    label?: string
    class?: string
    strip?: Snippet
  } = $props()

  let menu = $state<{ x: number, y: number } | null>(null)

  const titlebar: Attachment<HTMLElement> = (bar) => {
    if (!$windowControlsReady) return
    return attachTitlebar(bar, () => ({
      actions: $shellState?.titlebarActions ?? { double: 'toggle-maximize', middle: 'none', right: 'menu' },
      run: (a) => windowAction(a),
      showMenu: (x, y) => { menu = { x, y } },
    }))
  }

  const maximized = $derived($shellState?.windowState === 'maximized')
  const run = (a: 'minimize' | 'toggle-maximize' | 'close') => () => {
    windowAction(a).catch((e) => console.warn('[leoposta] window action failed:', e))
  }
</script>

{#if strip}
  <div class="drag-strip" {@attach titlebar}>{@render strip()}</div>
{:else}
  <header class="headerbar {klass}" {@attach titlebar} aria-label={label}>
    {#if controlsStart}<WindowControls side="start" />{/if}
    <div class="start">{@render start?.()}</div>
    <div class="title">{@render title?.()}</div>
    <div class="end">{@render end?.()}</div>
    {#if controlsEnd}<WindowControls side="end" />{/if}
  </header>
{/if}

{#if menu}
  <ContextMenu
    x={menu.x}
    y={menu.y}
    items={[
      { label: 'Minimize', action: run('minimize') },
      { label: maximized ? 'Restore' : 'Maximize', action: run('toggle-maximize') },
      { divider: true, label: '' },
      { label: 'Close', action: run('close') },
    ]}
    onClose={() => { menu = null }}
  />
{/if}

<style>
  .drag-strip { flex: none; }
  .headerbar {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 46px;
    height: 46px;
    padding: 6px 7px;
    box-sizing: border-box;
    flex: none;
    color: var(--headerbar-fg-color, var(--color-text));
    -webkit-user-select: none;
    user-select: none;
  }
  .start, .end {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
    min-width: 0;
  }
  .title {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    padding: 0 12px;
    overflow: hidden;
  }
  .headerbar > * { transition: filter 200ms ease-out; }
  :global(:root[data-backdrop]) .headerbar > * { filter: opacity(0.5); }
</style>
