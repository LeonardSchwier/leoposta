<script lang="ts">
  let { title }: { title: string } = $props()
</script>

<div class="banner" role="status">{title}</div>

<style>
  .banner {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 34px;
    padding: 6px 12px;
    box-sizing: border-box;
    text-align: center;
    background: color-mix(in srgb, #7d7d83 30%, var(--secondary-sidebar-bg-color, var(--color-bg)));
    color: var(--color-text);
  }
</style>
