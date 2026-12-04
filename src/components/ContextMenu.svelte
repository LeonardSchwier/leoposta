<script lang="ts">
  interface MenuItem {
    label: string
    icon?: string
    action?: () => void
    danger?: boolean
    divider?: boolean
  }
  let {
    x = 0,
    y = 0,
    items = [],
    onClose
  }: {
    x?: number
    y?: number
    items?: MenuItem[]
    onClose?: () => void
  } = $props()

  let menu: HTMLDivElement | undefined = $state()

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

  // While open the menu owns the keyboard (capture phase, before App's
  // shortcuts): arrows/Home/End move, Escape and Tab close, Enter/Space act
  // through the focused button. Nothing reaches the app behind it (a "d"
  // would delete the message, Escape would deselect it).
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
      case 'Enter': case ' ': break // the focused button's own click
      default: if (e.key.length === 1) e.preventDefault()
    }
  }

  $effect(() => {
    // Back to where the user was (the row, the folder) when the menu goes.
    const opener = document.activeElement as HTMLElement | null
    focusItem(0)
    window.addEventListener('click', handleGlobalClick)
    window.addEventListener('keydown', handleKey, true)
    return () => {
      window.removeEventListener('click', handleGlobalClick)
      window.removeEventListener('keydown', handleKey, true)
      // Only if focus is still ours: an item that opened a dialog ("Move to…")
      // gave the focus to that dialog, and it must keep it.
      const a = document.activeElement
      const ours = !a || a === document.body || !!menu?.contains(a)
      if (ours && opener && opener.isConnected && opener !== document.body) opener.focus()
    }
  })
</script>

<div
  class="context-menu lp-menu"
  role="menu"
  aria-orientation="vertical"
  tabindex="-1"
  bind:this={menu}
  style="left: {Math.min(x, (typeof window !== 'undefined' ? window.innerWidth - 220 : 1200))}px; top: {Math.min(y, (typeof window !== 'undefined' ? window.innerHeight - (items.length * 34 + 20) : 720))}px"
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
        onclick={() => {
          item.action?.()
          onClose?.()
        }}
      >
        {#if item.icon}<span class="item-icon">{item.icon}</span>{/if}
        <span class="item-label">{item.label}</span>
      </button>
    {/if}
  {/each}
</div>

<style>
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
    font-size: 15px;
    width: 20px;
    text-align: center;
    flex-shrink: 0;
  }

  .item-label {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .context-menu-divider {
    height: 1px;
    background: var(--color-border);
    margin: 4px 6px;
  }
</style>
