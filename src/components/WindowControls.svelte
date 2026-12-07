<script lang="ts">
  // Minimize / maximize / close in the desktop app (docs/design/native-ui.md
  // §5.1–5.2): order and side from GNOME's button layout, shown only once the
  // shell answered the IPC probe (no inert chrome), never in the browser.
  import Icon from './Icon.svelte'
  import { shellState, windowControlsReady, windowAction, type WindowButton } from '../lib/shell'

  let { side }: { side: 'start' | 'end' } = $props()

  const buttons = $derived<WindowButton[]>($windowControlsReady && $shellState ? $shellState.buttonLayout[side] : [])
  const maximized = $derived($shellState?.windowState === 'maximized')

  function label(b: WindowButton): string {
    if (b === 'minimize') return 'Minimize'
    if (b === 'close') return 'Close'
    return maximized ? 'Restore' : 'Maximize'
  }

  function click(b: WindowButton) {
    const action = b === 'maximize' ? 'toggle-maximize' : b
    windowAction(action).catch((e) => console.warn('[leoposta] window action failed:', e))
  }
</script>

{#if buttons.length > 0}
  <div class="window-controls" data-side={side} data-testid="window-controls-{side}">
    {#each buttons as b (b)}
      <button
        type="button"
        class="window-control"
        data-control={b}
        aria-label={label(b)}
        title={label(b)}
        onclick={() => click(b)}
      >
        <span class="circle"><Icon name={b === 'maximize' ? (maximized ? 'restore' : 'maximize') : b} /></span>
      </button>
    {/each}
  </div>
{/if}

<style>
  .window-controls {
    display: flex;
    align-items: center;
    gap: 3px;
    flex: none;
  }
  /* 34x34 hit box, visible 24 px circle (libadwaita _header-bar.scss). */
  .window-control {
    width: 34px;
    height: 34px;
    padding: 0;
    border: none;
    border-radius: 9999px;
    background: transparent;
    color: inherit;
    display: grid;
    place-items: center;
    cursor: default;
  }
  .circle {
    width: 24px;
    height: 24px;
    border-radius: 9999px;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, currentColor 10%, transparent);
    transition: background-color 200ms var(--ease-out-quad, ease-out);
  }
  .window-control:hover .circle { background: color-mix(in srgb, currentColor 15%, transparent); }
  .window-control:active .circle { background: color-mix(in srgb, currentColor 30%, transparent); }
  .window-control:focus-visible { outline-offset: -2px; }
</style>
