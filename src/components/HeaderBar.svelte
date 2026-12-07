<script lang="ts">
  // A libadwaita-style header bar (docs/design/native-ui.md §4.2, §5.1):
  // 46 px, flat on its pane's colour, start / centred title / end. In the
  // desktop app it is the title bar: empty space drags the window, and
  // double / middle / right click follow the GNOME settings (lib/windowDrag.ts).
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
  }: {
    start?: Snippet
    title?: Snippet
    end?: Snippet
    controlsStart?: boolean
    controlsEnd?: boolean
    label?: string
    class?: string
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

<header class="headerbar {klass}" {@attach titlebar} aria-label={label}>
  {#if controlsStart}<WindowControls side="start" />{/if}
  <div class="start">{@render start?.()}</div>
  <div class="title">{@render title?.()}</div>
  <div class="end">{@render end?.()}</div>
  {#if controlsEnd}<WindowControls side="end" />{/if}
</header>

{#if menu}
  <!-- Our own window menu when the system one is not available (§5.7). -->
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
  /* Backdrop: the top bar's contents fade to 50 % (§5.1). */
  .headerbar > * { transition: filter 200ms ease-out; }
  :global(:root[data-backdrop]) .headerbar > * { filter: opacity(0.5); }
</style>
