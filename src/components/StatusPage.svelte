<script lang="ts">
  import type { Snippet } from 'svelte'
  import Icon from './Icon.svelte'
  import type { IconName } from '../lib/icons'

  let { icon, title, description = '', compact = false, class: klass = '', children }: {
    icon: IconName
    title: string
    description?: string
    compact?: boolean
    class?: string
    children?: Snippet
  } = $props()
</script>

<div class="status-page {klass}" class:compact>
  <span class="status-icon"><Icon name={icon} size={compact ? 96 : 128} /></span>
  <h2>{title}</h2>
  {#if description}<p class="status-description">{description}</p>{/if}
  {#if children}<div class="status-children">{@render children()}</div>{/if}
</div>

<style>
  .status-page {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    gap: 12px;
    padding: 36px 12px;
    box-sizing: border-box;
    min-height: 0;
    color: var(--color-text);
  }
  .status-icon {
    display: flex;
    margin-bottom: 24px;
    opacity: 0.55;
  }
  h2 {
    margin: 0;
    font-size: 20pt;
    font-weight: 800;
    line-height: 1.2;
  }
  .status-description {
    margin: 0;
    max-width: 440px;
    line-height: 1.4;
  }
  .status-children {
    margin-top: 24px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
  }
  .compact { gap: 6px; padding: 24px 12px; }
  .compact .status-icon { margin-bottom: 12px; }
  .compact h2 { font-size: 15pt; font-weight: 700; }
  .compact .status-children { margin-top: 12px; }
</style>
