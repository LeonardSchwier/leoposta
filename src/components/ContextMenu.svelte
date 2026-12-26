<script lang="ts">
  import { onMount } from 'svelte'
  import Icon from './Icon.svelte'
  import type { MenuItem } from '../lib/menuItem'
  let {
    x = 0,
    y = 0,
    items = [],
    label = undefined,
    anchorX = undefined,
    onClose
  }: {
    x?: number
    y?: number
    items?: MenuItem[]
    label?: string
    anchorX?: number
    onClose?: () => void
  } = $props()

  const ariaKeys = (accel: string) => accel.split('+').map((k) => (k === 'Ctrl' ? 'Control' : k)).join('+')

  let menu: HTMLDivElement | undefined = $state()

  const view = typeof window !== 'undefined' ? window : { innerWidth: 1420, innerHeight: 740 }
  let width = $state(220)
  const left = $derived(anchorX === undefined
    ? Math.min(x, view.innerWidth - 220)
    : Math.max(6, Math.min(anchorX - width / 2, view.innerWidth - width - 6)))
  const top = $derived(Math.max(8, Math.min(y, view.innerHeight - (items.length * 34 + 20))))
  const arrowLeft = $derived(anchorX === undefined || top !== y ? null : Math.max(left + 18, Math.min(anchorX, left + width - 18)) - 7)

  function handleGlobalClick(e: MouseEvent) {
    const target = e.target as HTMLElement
    if (target && (target.closest('.context-menu'))) {
      return
    }
    onClose?.()
  }

  const menuItems = () => [...(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])]

  function focusItem(i: number) {
    const all = menuItems()
    if (all.length) all[(i + all.length) % all.length].focus()
  }

  function handleKey(e: KeyboardEvent) {
    const all = menuItems()
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    e.stopPropagation()
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); focusItem(at + 1); break
      case 'ArrowUp': e.preventDefault(); focusItem(at < 0 ? -1 : at - 1); break
      case 'Home': e.preventDefault(); focusItem(0); break
      case 'End': e.preventDefault(); focusItem(-1); break
      case 'Escape': e.preventDefault(); onClose?.(); break
      case 'Tab': e.preventDefault(); onClose?.(); break
      case 'Enter': case ' ': break
      default: if (e.key.length === 1) e.preventDefault()
    }
  }

  onMount(() => {
    const opener = document.activeElement as HTMLElement | null
    width = menu?.offsetWidth || width
    focusItem(0)
    window.addEventListener('click', handleGlobalClick)
    window.addEventListener('keydown', handleKey, true)
    return () => {
      window.removeEventListener('click', handleGlobalClick)
      window.removeEventListener('keydown', handleKey, true)
      const a = document.activeElement
      const ours = !a || a === document.body || !!menu?.contains(a)
      if (ours && opener && opener.isConnected && opener !== document.body) opener.focus()
    }
  })
</script>

<div
  class="context-menu lp-menu"
  role="menu"
  aria-label={label}
  aria-orientation="vertical"
  tabindex="-1"
  bind:this={menu}
  style:left="{left}px"
  style:top="{top}px"
  style:max-height="{view.innerHeight - top - 8}px"
  style:overflow-y="auto"
>
  {#each items as item, i (i)}
    {#if item.divider}
      <div class="context-menu-divider" role="separator"></div>
    {:else}
      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        class="context-menu-item"
        class:danger={item.danger}
        aria-keyshortcuts={item.accel ? ariaKeys(item.accel) : undefined}
        onclick={() => {
          item.action?.()
          onClose?.()
        }}
      >
        {#if item.icon}<span class="item-icon"><Icon name={item.icon} /></span>{/if}
        <span class="item-label">{item.label}</span>
        {#if item.accel}<span class="item-accel">{item.accel}</span>{/if}
      </button>
    {/if}
  {/each}
</div>
{#if arrowLeft !== null}
  <div class="popover-arrow" aria-hidden="true" style:left="{arrowLeft}px" style:top="{top - 6}px"></div>
{/if}

<style>
  .popover-arrow {
    position: fixed;
    z-index: 10000;
    width: 14px;
    height: 7px;
    background: var(--popover-bg-color, var(--color-bg));
    clip-path: polygon(50% 0, 100% 100%, 0 100%);
    pointer-events: none;
  }

  .context-menu {
    position: fixed;
    z-index: 9999;
    min-width: 200px;
    max-width: 280px;
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: 10px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.15);
    padding: 4px;
    display: flex;
    flex-direction: column;
    gap: 1px;
    background-image: linear-gradient(180deg, rgba(255,255,255,0) 0%, rgba(0,0,0,0) 100%);
  }

  .context-menu-item {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 10px;
    background: transparent;
    border: none;
    border-radius: 7px;
    color: var(--color-text);
    font-size: 13px;
    cursor: pointer;
    flex-shrink: 0;
    text-align: left;
    transition: background 0.1s;
    width: 100%;
  }

  .context-menu-item:hover,
  .context-menu-item:focus-visible {
    background: var(--color-hover);
    outline: none;
  }
  .context-menu:focus { outline: none; }

  .context-menu-item.danger {
    color: var(--color-danger);
  }

  .context-menu-item.danger:hover {
    background: var(--danger-bg);
  }

  .item-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    flex-shrink: 0;
  }

  .item-label {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .item-accel {
    flex: none;
    margin-left: 12px;
    color: var(--color-text-secondary);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
  }

  .context-menu-divider {
    height: 1px;
    background: var(--color-border);
    margin: 4px 6px;
  }
</style>
