<script lang="ts">
  let { title, subtitle = '', status = '', folder = false }: { title: string, subtitle?: string, status?: string | null, folder?: boolean } = $props()
</script>

{#if folder}
  <h2 class="headerbar-title folder-title" data-testid="main-title">{title}</h2>
{:else}
  <span class="headerbar-title" data-testid="main-title">{title}</span>
{/if}
{#if subtitle}<span class="headerbar-subtitle numeric">{subtitle}</span>{/if}
{#if status}<span class="headerbar-subtitle numeric" data-testid="offline-line" role="status">{status}</span>{/if}

<style>
  .headerbar-title {
    margin: 0;
    font-size: 1em;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }
  .headerbar-subtitle {
    font-size: 0.83em;
    color: var(--color-text-secondary);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
