<script lang="ts">
  import { iconUrl, type IconName } from '../lib/icons'
  // Decorative: the button around it carries the label and the tooltip.
  let { name, size = 16 }: { name: IconName, size?: number } = $props()
</script>

<span
  class="icon"
  data-icon={name}
  aria-hidden="true"
  style:--icon-url={`url("${iconUrl(name)}")`}
  style:--icon-size={`${size}px`}
></span>

<style>
  .icon {
    /* Defaults; the element's own style sets both. */
    --icon-size: 16px;
    --icon-url: none;
    display: inline-block;
    flex: none;
    width: var(--icon-size);
    height: var(--icon-size);
    background-color: currentColor;
    -webkit-mask: var(--icon-url) center / var(--icon-size) var(--icon-size) no-repeat;
    mask: var(--icon-url) center / var(--icon-size) var(--icon-size) no-repeat;
    vertical-align: middle;
  }
</style>
