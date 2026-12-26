<script lang="ts">
  import { onMount } from 'svelte'
  import type { MenuItem } from '../lib/menuItem'
  import HeaderBar from './HeaderBar.svelte'
  import Icon from './Icon.svelte'
  import type { IconName } from '../lib/icons'
  import { store, type Folder } from '../store'
  import ContextMenu from './ContextMenu.svelte'
  import AccountSwitcher from './AccountSwitcher.svelte'
  import { specialFolderPath } from '../lib/specialFolders'
  import { MESSAGE_DND_MIME, decodeDragIds } from '../lib/dragDrop'
  import {
    buildFolderTree,
    loadExpanded,
    saveExpanded,
    toggleExpanded,
    renameExpanded,
    type FolderNode
  } from '../lib/folderTree'

  let {
    onFolderSelect,
    onCompose,
    onSettings,
    onShortcuts = undefined as undefined | (() => void),
    onAbout = undefined as undefined | (() => void),
    menuOpen = $bindable(false),
    onNewFolder,
    onNewSubFolder,
    onRenameFolder,
    onDeleteFolder,
    onMoveMessages = undefined as undefined | ((ids: string[], folderId: string) => void),
    folders: apiFolders = [],
    activeView: activeViewProp = ''
  } = $props()

  let dropTargetId = $state<string | null>(null)

  function acceptsMessageDrag(e: DragEvent): boolean {
    const types = e.dataTransfer?.types
    return !!types && (types.includes(MESSAGE_DND_MIME) || types.includes('text/plain'))
  }
  function handleFolderDragOver(e: DragEvent, folderId: string) {
    if (!acceptsMessageDrag(e)) return
    if (folderId === $store.activeFolder) return
    e.preventDefault()
    e.stopPropagation()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    dropTargetId = folderId
  }
  function handleFolderDragLeave(e: DragEvent, folderId: string) {
    const row = e.currentTarget as HTMLElement
    if (row.contains(e.relatedTarget as Node | null)) return
    if (dropTargetId === folderId) dropTargetId = null
  }
  onMount(() => {
    const clear = () => { dropTargetId = null }
    window.addEventListener('dragend', clear, true)
    window.addEventListener('drop', clear, true)
    return () => {
      window.removeEventListener('dragend', clear, true)
      window.removeEventListener('drop', clear, true)
    }
  })
  function handleFolderDrop(e: DragEvent, folderId: string) {
    e.preventDefault()
    e.stopPropagation()
    dropTargetId = null
    if (!acceptsMessageDrag(e)) return
    const ids = decodeDragIds((mime) => e.dataTransfer?.getData(mime) ?? '')
    if (ids && ids.length > 0) onMoveMessages?.(ids, folderId)
  }

  let menuPos = $state({ x: 0, y: 0 })
  let menuItems = $state<MenuItem[] | null>(null)
  function showMenu(e: MouseEvent, items: MenuItem[]) {
    e.preventDefault()
    e.stopPropagation()
    menuPos = { x: e.clientX, y: e.clientY }
    menuItems = items
  }
  function closeMenu() { menuItems = null }

  let menuButton: HTMLButtonElement | undefined = $state()
  const primaryItems: MenuItem[] = [
    { label: 'Preferences', accel: 'Ctrl+,', action: () => onSettings?.() },
    { label: 'Keyboard Shortcuts', accel: 'Ctrl+?', action: () => onShortcuts?.() },
    { label: 'About Leoposta', action: () => onAbout?.() },
  ]
  const primaryAt = $derived.by(() => {
    if (!menuOpen || !menuButton) return { x: 6, y: 46 }
    const r = menuButton.getBoundingClientRect()
    return { x: Math.max(6, r.left + r.width / 2 - 100), y: r.bottom + 4 }
  })

  const newFolderItem: MenuItem = { label: 'New Folder', icon: 'folder', action: () => onNewFolder?.() }

  function folderItems(folder: Folder): MenuItem[] {
    return [
      newFolderItem,
      { label: 'New Subfolder', icon: 'add', action: () => newSubFolder(folder) },
      { label: 'Rename', icon: 'edit', action: () => renameFolder(folder) },
      { divider: true, label: '', action: undefined },
      { label: 'Delete Folder', icon: 'trash', danger: true, action: () => onDeleteFolder?.(folder) },
    ]
  }

  function newSubFolder(folder: Folder) {
    if (!expandedFolders.has(folder.id)) toggleFolder(folder.id)
    onNewSubFolder?.(folder.id)
  }

  async function renameFolder(folder: Folder) {
    const to = await onRenameFolder?.(folder)
    if (typeof to === 'string' && to && to !== folder.id) {
      expandedFolders = renameExpanded(expandedFolders, folder.id, to, folder.delimiter)
      saveExpanded(expandedFolders)
    }
  }
  
  const appView = $derived(activeViewProp === 'calendar' || activeViewProp === 'contacts' || activeViewProp === 'tasks')
  const activeFolder = $derived(appView || $store.unified ? '' : $store.activeFolder)
  function unseenOf(path: string): number {
    const f = (apiFolders || []).find((x) => x.id === path)
    return typeof f?.unseen === 'number' ? f.unseen : 0
  }
  
  const specialFolders: { id: string, name: string, icon: IconName, view?: boolean }[] = $derived([
    { id: 'INBOX', name: 'Inbox', icon: 'inbox' },
    { id: specialFolderPath(apiFolders, '\\Sent', 'Sent'), name: 'Sent', icon: 'send' },
    { id: 'scheduled', name: 'Scheduled', icon: 'scheduled', view: true },
    { id: specialFolderPath(apiFolders, '\\Drafts', 'Drafts'), name: 'Drafts', icon: 'edit' },
    { id: specialFolderPath(apiFolders, '\\Archive', 'Archive'), name: 'Archive', icon: 'archive' },
    { id: specialFolderPath(apiFolders, '\\Junk', 'Junk'), name: 'Junk', icon: 'junk' },
    { id: specialFolderPath(apiFolders, '\\Trash', 'Trash'), name: 'Trash', icon: 'trash' },
  ])

  const appItems: { id: string, name: string, icon: IconName }[] = [
    { id: 'calendar', name: 'Calendar', icon: 'calendar' },
    { id: 'contacts', name: 'Contacts', icon: 'contacts' },
    { id: 'tasks', name: 'Tasks', icon: 'tasks' },
  ]
  const activeId = $derived((activeViewProp as string) || '')
  function isAppActive(id: string) { return activeId === id }
  
  const customFolders = $derived((apiFolders || []).filter((f) => !f.specialUse))
  const folderTree = $derived(buildFolderTree<Folder>(customFolders))

  let expandedFolders = $state<Set<string>>(loadExpanded())

  function toggleFolder(folderId: string) {
    expandedFolders = toggleExpanded(expandedFolders, folderId)
    saveExpanded(expandedFolders)
  }

  function displayName(node: FolderNode<Folder>): string {
    return node.folder.name || node.id
  }

  function isAncestorOfActive(node: FolderNode<Folder>): boolean {
    return node.children.some((c) => c.id === activeFolder || isAncestorOfActive(c))
  }

  function openFolder(node: FolderNode<Folder>) {
    if (node.folder.noselect) {
      if (node.children.length > 0) toggleFolder(node.id)
      return
    }
    onFolderSelect(node.id)
  }
</script>

{#snippet folderNode(node: FolderNode<Folder>)}
  {@const hasChildren = node.children.length > 0}
  {@const isExpanded = hasChildren && expandedFolders.has(node.id)}
  <li
    class="folder-node"
    role="treeitem"
    aria-selected={activeFolder === node.id}
    aria-expanded={hasChildren ? isExpanded : undefined}
  >
    <div
      class="folder-row"
      class:active={activeFolder === node.id}
      class:ancestor-active={!isExpanded && isAncestorOfActive(node)}
      class:drop-target={!node.folder.noselect && dropTargetId === node.id}
      style:padding-left="{4 + node.depth * 14}px"
      ondragover={(e) => { if (!node.folder.noselect) handleFolderDragOver(e, node.id) }}
      ondragleave={(e) => { if (!node.folder.noselect) handleFolderDragLeave(e, node.id) }}
      ondrop={(e) => { if (!node.folder.noselect) handleFolderDrop(e, node.id) }}
      oncontextmenu={(e) => showMenu(e, folderItems(node.folder))}
      role="presentation"
    >
      {#if hasChildren}
        <button
          type="button"
          class="folder-toggle"
          aria-expanded={isExpanded}
          aria-label="{isExpanded ? 'Collapse' : 'Expand'} {displayName(node)}"
          onclick={(e) => { e.stopPropagation(); toggleFolder(node.id) }}
        >
          <span class="chevron" class:open={isExpanded}><Icon name="expander" /></span>
        </button>
      {:else}
        <span class="chevron-placeholder"></span>
      {/if}
      <button
        type="button"
        class="folder-open"
        class:noselect={node.folder.noselect}
        title={node.id}
        onclick={() => openFolder(node)}
      >
        <span class="folder-icon"><Icon name="folder" /></span>
        <span class="folder-name">{displayName(node)}</span>
        {#if !node.folder.noselect && unseenOf(node.id) > 0}
          <span class="badge" aria-label="{unseenOf(node.id)} unread">{unseenOf(node.id)}</span>
        {/if}
      </button>
    </div>
    {#if isExpanded}
      <ul class="folder-children" role="group">
        {#each node.children as child (child.id)}
          {@render folderNode(child)}
        {/each}
      </ul>
    {/if}
  </li>
{/snippet}

<aside class="sidebar">
  <HeaderBar controlsStart label="Folders header bar" class="sidebar-headerbar">
    {#snippet start()}
      <button type="button" class="compose-btn" aria-label="New Message" title="New Message" onclick={onCompose}>
        <Icon name="compose" />
      </button>
    {/snippet}
    {#snippet title()}<h1 class="logo">Leoposta</h1>{/snippet}
    {#snippet end()}
      <button
        type="button"
        class="primary-menu-btn"
        aria-label="Main Menu"
        title="Main Menu"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        bind:this={menuButton}
        onclick={(e) => { e.stopPropagation(); menuOpen = !menuOpen }}
      >
        <Icon name="menu" />
      </button>
    {/snippet}
  </HeaderBar>
  {#if $store.accounts.length > 1}
    <div class="sidebar-header">
      <AccountSwitcher />
    </div>
  {/if}
  
  <nav class="folder-list">
    <div class="section-label">Apps</div>
    {#each appItems as app (app.id)}
      <button
        class="folder-item"
        class:active={isAppActive(app.id)}
        onclick={() => onFolderSelect(app.id, 'view')}
      >
        <span class="folder-icon"><Icon name={app.icon} /></span>
        <span class="folder-name">{app.name}</span>
      </button>
    {/each}

    <div class="section-label">Mailboxes</div>
    {#if $store.accounts.length > 1}
      <button class="folder-item" class:active={$store.unified && !appView} onclick={() => onFolderSelect('all', 'view')}>
        <span class="folder-icon"><Icon name="inbox" /></span>
        <span class="folder-name">All Inboxes</span>
      </button>
    {/if}
    {#each specialFolders as folder (folder.id)}
      <button
        class="folder-item"
        class:active={folder.view ? isAppActive(folder.id) : activeFolder === folder.id}
        class:drop-target={!folder.view && dropTargetId === folder.id}
        ondragover={(e) => { if (!folder.view) handleFolderDragOver(e, folder.id) }}
        ondragleave={(e) => { if (!folder.view) handleFolderDragLeave(e, folder.id) }}
        ondrop={(e) => { if (!folder.view) handleFolderDrop(e, folder.id) }}
        onclick={() => onFolderSelect(folder.id, folder.view ? 'view' : 'folder')}
      >
        <span class="folder-icon"><Icon name={folder.icon} /></span>
        <span class="folder-name">{folder.name}</span>
        {#if !folder.view && unseenOf(folder.id) > 0}
          <span class="badge" aria-label="{unseenOf(folder.id)} unread">{unseenOf(folder.id)}</span>
        {/if}
      </button>
    {/each}
    
    <div class="section-label section-label-row" role="presentation" oncontextmenu={(e) => showMenu(e, [newFolderItem])}>
      <span>Folders</span>
      <button type="button" class="section-add" title="New folder" aria-label="New folder" onclick={() => onNewFolder?.()}><Icon name="add" /></button>
    </div>
    {#if folderTree.length > 0}
      <ul class="folder-tree" role="tree" aria-label="Folders">
        {#each folderTree as node (node.id)}
          {@render folderNode(node)}
        {/each}
      </ul>
    {/if}
  </nav>
  

  {#if menuOpen}
    <ContextMenu x={primaryAt.x} y={primaryAt.y} label="Main Menu" items={primaryItems} onClose={() => { menuOpen = false }} />
  {/if}

  {#if menuItems}
    <ContextMenu
      x={menuPos.x}
      y={menuPos.y}
      items={menuItems}
      onClose={closeMenu}
    />
  {/if}
</aside>

<style>
  .sidebar {
    width: var(--sidebar-w, 240px);
    flex-shrink: 0;
    background: var(--color-sidebar);
    border-right: 1px solid var(--color-border);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  
  .sidebar-header {
    padding: 12px 12px 8px;
    border-bottom: 1px solid var(--color-border);
  }
  
  .logo {
    font-size: 1em;
    font-weight: 700;
    color: var(--color-text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  
  .compose-btn,
  .primary-menu-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 34px;
    padding: 0;
    background: transparent;
    color: inherit;
    border: none;
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition: background-color var(--motion-hover) var(--ease-out);
  }

  .compose-btn:hover,
  .primary-menu-btn:hover,
  .primary-menu-btn[aria-expanded="true"] {
    background: var(--color-hover);
  }

  .compose-btn:active,
  .primary-menu-btn:active {
    background: color-mix(in srgb, currentColor 16%, transparent);
  }
  
  .folder-list {
    flex: 1;
    overflow-y: auto;
    padding: 4px 6px;
  }
  
  .section-label {
    font-size: 10px;
    font-weight: 600;
    color: var(--color-text-secondary);
    text-transform: uppercase;
    letter-spacing: 0.6px;
    padding: 10px 8px 3px;
  }
  
  .section-label-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .section-add {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--color-text-secondary);
    font-size: 14px;
    line-height: 1;
    cursor: pointer;
  }

  .section-add:hover {
    background: var(--color-hover);
    color: var(--color-text);
  }

  .folder-item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 6px 8px;
    background: transparent;
    border: none;
    border-radius: 6px;
    font-size: 13px;
    color: var(--color-text);
    cursor: pointer;
    transition: background-color var(--motion-hover) var(--ease-out), box-shadow var(--motion-hover) var(--ease-out);
    text-align: left;
    position: relative;
  }
  
  .folder-item:hover {
    background: var(--color-hover);
    transition-duration: 0s;
  }

  .folder-item.drop-target,
  .folder-row.drop-target {
    background: var(--color-accent-soft);
    box-shadow: inset 0 0 0 1.5px var(--color-accent);
    transition-duration: 0s;
  }
  .folder-item.drop-target .folder-icon,
  .folder-row.drop-target .folder-icon {
    transform: scale(1.18);
  }

  .folder-item.active {
    background: var(--color-selected);
    font-weight: 500;
  }
  
  .folder-icon {
    display: inline-flex;
    transition: transform var(--motion-hover) var(--ease-out);
    width: 16px;
    height: 16px;
    flex-shrink: 0;
  }
  
  .folder-name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  
  .badge {
    background: var(--color-accent);
    color: var(--color-on-accent);
    font-size: 10px;
    font-weight: 600;
    min-width: 18px;
    height: 18px;
    border-radius: 9px;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0 5px;
    flex-shrink: 0;
  }
  
  .folder-tree,
  .folder-children {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .folder-node {
    margin-bottom: 1px;
  }

  .folder-row {
    display: flex;
    align-items: center;
    gap: 2px;
    width: 100%;
    padding: 0 8px 0 4px;
    border-radius: 6px;
    font-size: 13px;
    color: var(--color-text);
    transition: background-color var(--motion-hover) var(--ease-out), box-shadow var(--motion-hover) var(--ease-out);
  }

  .folder-row:hover {
    transition-duration: 0s;
    background: var(--color-hover);
  }

  .folder-row.active {
    background: var(--color-selected);
    font-weight: 500;
  }

  .folder-row.ancestor-active .folder-name {
    font-weight: 500;
  }

  .folder-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    flex-shrink: 0;
    padding: 0;
    background: transparent;
    border: none;
    border-radius: 4px;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .folder-toggle:hover {
    background: var(--color-border);
    color: var(--color-text);
  }

  .folder-toggle:focus-visible,
  .folder-open:focus-visible {
    outline: 2px solid var(--color-accent);
    outline-offset: -2px;
  }

  .chevron {
    display: inline-flex;
    transition: transform 150ms ease-in-out;
  }

  .chevron.open {
    transform: rotate(90deg);
  }

  .chevron-placeholder {
    width: 20px;
    flex-shrink: 0;
  }

  .folder-open .badge { margin-left: auto; margin-right: 6px; }
  .folder-open {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 1;
    min-width: 0;
    padding: 5px 0;
    background: transparent;
    border: none;
    border-radius: 4px;
    font: inherit;
    color: inherit;
    text-align: left;
    cursor: pointer;
  }

  .folder-open.noselect {
    color: var(--color-text-secondary);
  }
  
  @media (max-width: 768px) {
    .sidebar {
      width: 56px;
    }
    .logo, .folder-name, .section-label {
      display: none;
    }
    .sidebar :global(.sidebar-headerbar) {
      flex-direction: column;
      height: auto;
      gap: 2px;
    }
    .sidebar :global(.sidebar-headerbar .title) {
      display: none;
    }
    .folder-item {
      justify-content: center;
      padding: 8px;
    }
    .folder-row {
      justify-content: center;
      padding: 4px !important;
    }
    .folder-open {
      flex: 0 0 auto;
    }
    .badge {
      position: absolute;
      top: 3px;
      right: 3px;
      min-width: 14px;
      height: 14px;
      font-size: 9px;
    }
  }
</style>
