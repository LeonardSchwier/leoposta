<script lang="ts">
  let { title, actionLabel = '', actionTitle = '', onAction = undefined, secondaryLabel = '', onSecondary = undefined, warning = false, testId = undefined }: {
    title: string
    actionLabel?: string
    actionTitle?: string
    onAction?: () => void
    secondaryLabel?: string
    onSecondary?: () => void
    warning?: boolean
    testId?: string
  } = $props()
</script>

<div class="banner" class:warning role="status" data-testid={testId}>
  <span class="banner-title">{title}</span>
  {#if secondaryLabel && onSecondary}
    <button type="button" class="banner-action" onclick={() => onSecondary?.()}>{secondaryLabel}</button>
  {/if}
  {#if actionLabel && onAction}
    <button type="button" class="banner-action" title={actionTitle || actionLabel} onclick={() => onAction?.()}>{actionLabel}</button>
  {/if}
</div>

<style>
  .banner {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    flex-wrap: wrap;
    min-height: 34px;
    padding: 6px 12px;
    box-sizing: border-box;
    text-align: center;
    background: color-mix(in srgb, #7d7d83 30%, var(--secondary-sidebar-bg-color, var(--color-bg)));
    color: var(--color-text);
  }
  .banner.warning {
    background: color-mix(in srgb, var(--warning-bg-color, #e5a50a) 25%, var(--view-bg-color, var(--color-bg)));
  }
  .banner-title { overflow-wrap: anywhere; }
  .banner-action {
    flex: none;
    min-height: 30px;
    padding: 0 14px;
    border: none;
    border-radius: var(--button-radius, 9px);
    background: color-mix(in srgb, currentColor 10%, transparent);
    color: inherit;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  .banner-action:hover { background: color-mix(in srgb, currentColor 15%, transparent); }
  .banner-action:active { background: color-mix(in srgb, currentColor 30%, transparent); }
</style>
