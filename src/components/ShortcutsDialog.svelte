<script lang="ts">
  import Dialog from './Dialog.svelte'
  import { SHORTCUT_GROUPS } from '../lib/shortcuts'

  let { onClose }: { onClose: () => void } = $props()
</script>

<Dialog label="Keyboard Shortcuts" {onClose} class="shortcuts-dialog">
  {#each SHORTCUT_GROUPS as group (group.title)}
    <section class="group">
      <h3>{group.title}</h3>
      <ul class="boxed-list">
        {#each group.shortcuts as s (s.label)}
          <li class="row" data-testid="shortcut">
            <span class="shortcut-label">{s.label}</span>
            <span class="keys">
              {#each s.keys as combo, i (i)}
                {#if i > 0}<span class="or">or</span>{/if}
                <span class="combo">
                  {#each combo as key, j (j)}{#if j > 0}<span class="plus">+</span>{/if}<kbd>{key}</kbd>{/each}
                </span>
              {/each}
            </span>
          </li>
        {/each}
      </ul>
    </section>
  {/each}
</Dialog>

<style>
  .group + .group { margin-top: 24px; }
  h3 {
    margin: 0 0 6px;
    font-size: inherit;
    font-weight: 700;
  }
  .boxed-list {
    list-style: none;
    margin: 0;
    padding: 0;
    background: var(--card-bg-color, var(--color-bg));
    border-radius: var(--card-radius, 12px);
    box-shadow: var(--card-shadow, 0 0 0 1px var(--color-border));
  }
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 50px;
    padding: 6px 12px;
    box-sizing: border-box;
  }
  .row + .row { box-shadow: inset 0 1px var(--card-shade-color, var(--color-border)); }
  .shortcut-label { flex: 1; min-width: 0; }
  .keys {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    align-items: center;
    gap: 6px;
  }
  .combo { display: inline-flex; align-items: center; gap: 3px; }
  .or, .plus { color: var(--color-text-secondary); font-size: 83.33%; }
  kbd {
    display: inline-block;
    min-width: 1.6em;
    padding: 2px 6px;
    box-sizing: border-box;
    border-radius: 6px;
    background: color-mix(in srgb, currentColor 10%, transparent);
    box-shadow: inset 0 -1px color-mix(in srgb, currentColor 15%, transparent);
    font: inherit;
    font-size: 83.33%;
    font-weight: 700;
    text-align: center;
  }
</style>
