<script lang="ts">
  import { store, getState, selectMessage, extendSelectionTo, toggleSelection, updateMessage, type MailMessage } from '../store'
  import { stripTags } from '../lib/stripTags'
  import { startReply } from '../lib/reply'
  import ContextMenu from './ContextMenu.svelte'
  import Icon from './Icon.svelte'
  import StatusPage from './StatusPage.svelte'
  import Banner from './Banner.svelte'
  import HeaderBar from './HeaderBar.svelte'
  import PaneTitle from './PaneTitle.svelte'
  import { onMount, tick, type Snippet } from 'svelte'
  import type { MenuItem } from '../lib/menuItem'
  import { computeVirtualRange, scrollToReveal } from '../lib/virtualList'
  import { hasFlag, isSpecialFolder, type MessageAction } from '../lib/messageActions'
  import { formatListDate } from '../lib/listDate'
  import { MESSAGE_DND_MIME, messageDragIds, encodeDragIds } from '../lib/dragDrop'
  import { attachMessageDragImage, dragImageMode } from '../lib/dragImage'
  import { ownerOf, sameOwner } from '../lib/mailRef'
  import { accountColor } from '../lib/accountColor'

  let { onCompose, onSelectMessage, onAction, onBulkAction, onMoveRequest, onSearch, ascending = false, onSort, onLoadMore, hasMore = false, loadingMore = false, searchQuery = '', isLoading = false, error = null, notice = null, subtitle = '', statusLine = null, headerStart = undefined, controlsStart = false, controlsEnd = false }: {
    onCompose?: () => void
    onSelectMessage?: (id: string, extend?: boolean, toggle?: boolean) => void
    onAction?: (id: string, action: MessageAction) => void
    onBulkAction?: (action: MessageAction, ids: string[]) => void
    onMoveRequest?: (id: string) => void
    onSearch?: (q: string) => void
    ascending?: boolean
    onSort?: () => void
    onLoadMore?: () => void
    hasMore?: boolean
    loadingMore?: boolean
    searchQuery?: string
    isLoading?: boolean
    error?: string | null
    notice?: string | null
    subtitle?: string
    statusLine?: string | null
    headerStart?: Snippet
    controlsStart?: boolean
    controlsEnd?: boolean
  } = $props()

  const ROW_HEIGHT = 80
  let scrollEl: HTMLDivElement | undefined = $state()
  let scrollState = $state({ scrollTop: 0, viewportHeight: 400 })
  function trackScroll(el: HTMLDivElement) {
    const measure = () => { scrollState = { scrollTop: el.scrollTop, viewportHeight: el.clientHeight } }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    el.addEventListener('scroll', measure, { passive: true })
    return () => {
      ro.disconnect()
      el.removeEventListener('scroll', measure)
    }
  }
  const messages = $derived($store.messages)
  onMount(() => {
    let shown: string | null = null
    return store.subscribe((s) => {
      const id = s.selectedMessageId
      if (id === shown) return
      shown = id
      if (!id || !scrollEl) return
      const onRow = !!document.activeElement?.classList.contains('message-row') && scrollEl.contains(document.activeElement)
      const to = scrollToReveal({ index: s.messages.findIndex((m) => m.id === id), itemHeight: ROW_HEIGHT, viewportHeight: scrollEl.clientHeight, scrollTop: scrollEl.scrollTop, totalItems: s.messages.length })
      if (to !== null) scrollEl.scrollTop = to
      void tick().then(() => {
        const active = scrollEl?.querySelector<HTMLElement>('.message-row.active')
        active?.scrollIntoView({ block: 'nearest' })
        if (onRow) active?.focus({ preventScroll: true })
      })
    })
  })
  const virtual = $derived(computeVirtualRange({ totalItems: messages.length, viewportHeight: scrollState.viewportHeight, scrollTop: scrollState.scrollTop, itemHeight: ROW_HEIGHT }))
  const slice = $derived(messages.slice(virtual.startIndex, virtual.endIndex))

  let menuPos = $state({ x: 0, y: 0 })
  let menuFor = $state<MailMessage | null>(null)
  function showMenu(e: MouseEvent, message: MailMessage) {
    e.preventDefault()
    e.stopPropagation()
    menuPos = { x: e.clientX, y: e.clientY }
    menuFor = message
  }
  function closeMenu() { menuFor = null }

  function targetsFor(message: MailMessage): string[] {
    const sel = getState().selectedIds
    if (sel.length > 1 && sel.includes(message.id)) return sel
    return [message.id]
  }

  function menuItems(opened: MailMessage): MenuItem[] {
    const message = $store.messages.find((m) => m.id === opened.id) ?? opened
    const id = message.id
    const targets = targetsFor(message)
    const n = targets.length > 1 ? ` (${targets.length})` : ''
    const bulk = (action: MessageAction) => () => onBulkAction?.(action, targets)
    const folders = $store.folders
    const folder = $store.activeFolder
    const inJunk = isSpecialFolder(folders, folder, '\\Junk', 'Junk')
    const inArchive = isSpecialFolder(folders, folder, '\\Archive', 'Archive')
    const inTrash = isSpecialFolder(folders, folder, '\\Trash', 'Trash')
    const chosen = $store.messages.filter((m) => targets.includes(m.id))
    const items: MenuItem[] = [
      { label: 'Reply', icon: 'reply', action: () => void startReply(message, 'reply') },
      { label: 'Reply All', icon: 'reply-all', action: () => void startReply(message, 'replyAll') },
      { label: 'Forward', icon: 'forward', action: () => void startReply(message, 'forward') },
      { divider: true, label: '', action: undefined },
      chosen.every(isRead)
        ? { label: `Mark as Unread${n}`, icon: 'unread', action: bulk('unread') }
        : { label: `Mark as Read${n}`, icon: 'read', action: bulk('read') },
      chosen.every(isFlagged)
        ? { label: `Unstar${n}`, icon: 'unstarred', action: bulk('unstar') }
        : { label: `Star${n}`, icon: 'starred', action: bulk('star') },
      { divider: true, label: '', action: undefined },
    ]
    if (sameOwner(targets)) items.push({ label: `Move to…${n}`, icon: 'folder', action: () => onMoveRequest?.(id) })
    if (!inArchive) items.push({ label: `Archive${n}`, icon: 'archive', action: bulk('archive') })
    items.push(inJunk
      ? { label: `Not Junk${n}`, icon: 'inbox', action: bulk('notJunk') }
      : { label: `Mark as Junk${n}`, icon: 'junk', action: bulk('junk') })
    items.push({ divider: true, label: '', action: undefined })
    items.push({ label: (inTrash ? 'Delete Permanently' : 'Delete') + n, icon: 'trash', danger: true, action: bulk('delete') })
    return items
  }

  function handleDragStart(e: DragEvent, message: MailMessage) {
    const ids = messageDragIds(getState().selectedIds, message.id)
    const payload = encodeDragIds(ids)
    if (e.dataTransfer) {
      e.dataTransfer.setData(MESSAGE_DND_MIME, payload)
      e.dataTransfer.setData('text/plain', payload)
      e.dataTransfer.effectAllowed = 'move'
      endDragImage()
      endDragImage = attachMessageDragImage(e.dataTransfer, document, {
        subject: message.subject,
        count: ids.length,
        mode: dragImageMode(navigator.userAgent, window.devicePixelRatio),
        at: { x: e.clientX, y: e.clientY },
      })
    }
    draggingIds = ids
  }
  let draggingIds = $state<string[]>([])
  let endDragImage: () => void = () => {}
  function handleDragEnd() {
    endDragImage()
    endDragImage = () => {}
    draggingIds = []
  }
  onMount(() => {
    window.addEventListener('drop', handleDragEnd, true)
    window.addEventListener('dragend', handleDragEnd, true)
    return () => {
      window.removeEventListener('drop', handleDragEnd, true)
      window.removeEventListener('dragend', handleDragEnd, true)
      endDragImage()
    }
  })
  
  const formatDate = (dateStr: string) => formatListDate(dateStr)
  
  function isRead(message: MailMessage) { return hasFlag(message, '\\Seen') }
  function isFlagged(message: MailMessage) { return hasFlag(message, '\\Flagged') }
  const HIDDEN_KEYWORDS = new Set(['$forwarded', '$mdnsent', '$junk', '$notjunk', 'junk', 'nonjunk', 'notjunk', '$phishing', '$submitpending', '$submitted'])
  function labelsOf(message: MailMessage): string[] {
    return (message.flags || []).filter((f: string) => !f.startsWith('\\') && !HIDDEN_KEYWORDS.has(f.toLowerCase()))
  }
  function getPreview(message: MailMessage): string {
    if (message.snippet) return message.snippet
    if (message.body) return message.body.substring(0, 100)
    if (message.bodyHtml) return stripTags(message.bodyHtml).substring(0, 100)
    const n = (message.attachments || []).filter((a: { inline?: boolean }) => !a.inline).length
    if (n) return n === 1 ? '1 attachment' : `${n} attachments`
    return ''
  }
  
  function handleSelect(message: MailMessage, extend = false, toggle = false) {
    if (toggle && !extend) {
      if (onSelectMessage) onSelectMessage(message.id, false, true)
      else toggleSelection(message.id)
      return
    }
    if (extend) {
      if (onSelectMessage) onSelectMessage(message.id, true)
      else extendSelectionTo(message.id)
      return
    }
    selectMessage(message.id)
    if (onSelectMessage) onSelectMessage(message.id)
  }
  function clearSearch(e: KeyboardEvent) {
    if (e.key !== 'Escape') return
    e.preventDefault()
    const field = e.currentTarget as HTMLInputElement
    if (!field.value) { field.blur(); return }
    field.value = ''
    onSearch?.('')
  }
  const folderTitle = $derived.by(() => {
    if ($store.unified) return 'All Inboxes'
    const id = $store.activeFolder
    if (id === 'INBOX') return 'Inbox'
    return $store.folders.find((f) => f.id === id)?.name || id
  })
  function rowTabIndex(id: string): 0 | -1 {
    const sel = $store.selectedMessageId
    const anchor = sel && messages.some((m) => m.id === sel) ? sel : messages[0]?.id
    return id === anchor ? 0 : -1
  }
</script>

<div class="message-list-container">
  <HeaderBar {controlsStart} {controlsEnd} label="Content header bar" class="main-headerbar list-headerbar">
    {#snippet start()}{@render headerStart?.()}{/snippet}
    {#snippet title()}
      <PaneTitle folder title={searchQuery ? `“${searchQuery}”` : folderTitle} {subtitle} status={statusLine} />
    {/snippet}
  </HeaderBar>
  {#if !$store.unified}
    <div class="list-header">
      <div class="search-box">
        <input
          type="text"
          placeholder="Search…"
          value={searchQuery}
          oninput={(e) => onSearch?.((e.target as HTMLInputElement).value)}
          onkeydown={clearSearch}
          class="search-input"
          data-search-input
        />
      </div>
      {#if onSort}
        <button type="button" class="date-sort" onclick={onSort}
          aria-label={ascending ? 'Sort by date, oldest first' : 'Sort by date, newest first'}
          title={ascending ? 'Oldest first. Show newest first' : 'Newest first. Show oldest first'}>
          Date <span aria-hidden="true">{ascending ? '↑' : '↓'}</span>
        </button>
      {/if}
    </div>
  {/if}
  
  {#if notice}<Banner title={notice} />{/if}

  {#if error}
    <div class="error-state">
      <p class="error-text">{error}</p>
    </div>
  {/if}
  
  {#if isLoading}
    <div class="loading lp-delayed" role="status" aria-busy="true" aria-live="polite">
      <span class="visually-hidden">Loading…</span>
      {#each [0, 1, 2, 3, 4, 5] as i (i)}
        <div class="skeleton-row" aria-hidden="true">
          <span class="lp-skeleton sk-from" style:width="{38 + ((i * 17) % 30)}%"></span>
          <span class="lp-skeleton sk-subject" style:width="{55 + ((i * 23) % 35)}%"></span>
          <span class="lp-skeleton sk-preview"></span>
        </div>
      {/each}
    </div>
  {:else if $store.messages.length === 0}
    <StatusPage class="empty-state" compact icon={searchQuery ? 'search' : 'inbox'} title={searchQuery ? 'No Results' : 'No Messages'} />
  {:else}
    {#key `${ascending}/${searchQuery}`}
    <div class="message-list" role="listbox" aria-label="Messages" tabindex="-1" bind:this={scrollEl} {@attach trackScroll}>
      <div class="virtual-spacer" style={`height:${virtual.paddingTop}px`}></div>
      {#each slice as message (message.id)}
        <div
          class="message-row"
          class:unread={!isRead(message)}
          class:selected={$store.selectedIds.includes(message.id)}
          class:active={$store.selectedMessageId === message.id}
          class:menu-target={menuFor?.id === message.id}
          role="option"
          aria-selected={$store.selectedIds.includes(message.id)}
          tabindex={rowTabIndex(message.id)}
          draggable={!$store.unified}
          class:dragging={draggingIds.includes(message.id)}
          ondragstart={(e) => handleDragStart(e, message)}
          ondragend={handleDragEnd}
          onmousedown={(e) => { if (e.shiftKey) e.preventDefault() }}
          onclick={(e) => handleSelect(message, e.shiftKey, e.ctrlKey || e.metaKey)}
          onkeydown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleSelect(message) } }}
          oncontextmenu={(e) => showMenu(e, message)}
        >
          {#if $store.unified}
            {@const owner = ownerOf(message.id)}
            <span class="account-mark" role="img" aria-label={`Account ${owner}`} title={owner} style:background={accountColor($store.accounts, owner)}></span>
          {/if}
          <div class="row-lead">
            {#if !isRead(message)}<span class="unread-dot" role="img" aria-label="Unread"></span>{/if}
          </div>
          <div class="message-info">
            <div class="message-top">
              <span class="sender-name">{message.from || message.fromAddress || '(no sender)'}</span>
              {#if message.hasAttachment || message.attachments?.some((a) => !a.inline)}
                <span class="attachment-flag" role="img" aria-label="Has attachments" title="Has attachments"><Icon name="attachment" /></span>
              {/if}
              <button
                type="button"
                class="star-btn"
                class:starred={isFlagged(message)}
                title={isFlagged(message) ? 'Unstar' : 'Star'}
                aria-label={isFlagged(message) ? 'Unstar' : 'Star'}
                aria-pressed={isFlagged(message) ? 'true' : 'false'}
                onclick={(e) => { e.stopPropagation(); onAction?.(message.id, isFlagged(message) ? 'unstar' : 'star') }}
              >
                <Icon name={isFlagged(message) ? 'starred' : 'unstarred'} />
              </button>
              <span class="message-date numeric">{formatDate(message.date)}</span>
            </div>
            <div class="message-subject">
              {#each labelsOf(message) as label (label)}<span class="label-chip">{label}</span>{/each}
              {message.subject || '(no subject)'}
            </div>
            <div class="message-preview">{getPreview(message)}</div>
          </div>
        </div>
      {/each}
      <div class="virtual-spacer" style={`height:${virtual.paddingBottom}px`}></div>
      {#if hasMore}
        <button type="button" class="load-more" disabled={loadingMore} onclick={() => onLoadMore?.()}>
          {loadingMore ? 'Loading…' : 'Load more'}
        </button>
      {/if}
    </div>
    {/key}
  {/if}

  {#if menuFor}
    <ContextMenu
      x={menuPos.x}
      y={menuPos.y}
      items={menuItems(menuFor)}
      onClose={closeMenu}
    />
  {/if}
</div>

<style>
  .message-list-container {
    width: var(--list-w, 40%);
    min-width: 280px;
    border-right: none;
    height: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  
  .list-header {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--color-border);
    background: var(--color-surface);
  }
  
  .date-sort {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 5px 9px;
    border-radius: 6px;
    border: 1px solid var(--color-border);
    background: var(--color-bg);
    color: var(--color-text);
    font-size: 12px;
    cursor: pointer;
  }
  .date-sort:hover { background: var(--color-hover); }
  .date-sort span { font-size: 16px; line-height: 1; }

  .search-box {
    min-width: 0;
    flex: 1;
  }
  
  .search-input {
    width: 100%;
    padding: 5px 10px;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    background: var(--color-bg);
    color: var(--color-text);
    font-size: 12px;
    outline: none;
  }
  
  .search-input:focus {
    border-color: var(--color-accent);
    box-shadow: 0 0 0 1px var(--color-accent);
  }
  
  .loading {
    flex: 1;
    overflow: hidden;
  }
  .skeleton-row {
    height: 80px;
    box-sizing: border-box;
    padding: 12px 12px 0 32px;
    border-bottom: 1px solid var(--color-border);
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .sk-from { height: 10px; }
  .sk-subject { height: 9px; }
  .sk-preview { height: 8px; width: 85%; opacity: 0.7; }
  .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  
  .error-state {
    padding: 12px;
    text-align: center;
  }
  
   .error-text {
    color: var(--color-danger);
    font-size: 13px;
   }
  
  .message-list {
    flex: 1;
    overflow-y: auto;
    position: relative;
  }

  .load-more {
    display: block;
    width: calc(100% - 24px);
    margin: 8px 12px 12px;
    padding: 8px;
    border: 1px solid var(--color-border, #ddd);
    border-radius: 6px;
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  .load-more:disabled { opacity: 0.6; cursor: default; }

  .virtual-spacer {
    width: 100%;
    flex-shrink: 0;
  }

  .message-row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 7px 12px 7px 6px;
    border-bottom: 1px solid var(--color-border);
    cursor: pointer;
    transition: background-color var(--motion-hover) var(--ease-out);
    position: relative;
    height: 80px;
    overflow: hidden;
    box-sizing: border-box;
  }
  
  .label-chip {
    display: inline-block;
    margin-right: 6px;
    padding: 0 6px;
    border-radius: 999px;
    background: var(--color-hover);
    color: var(--color-text-secondary);
    font-size: 11px;
    font-weight: 500;
    line-height: 16px;
  }
  .message-row:hover {
    background: var(--color-hover);
    transition-duration: 0s;
  }
  
  .message-row.selected {
    background: var(--color-selected);
    transition-duration: 0s;
  }
  .message-row.menu-target {
    outline: 2px solid var(--color-accent);
    outline-offset: -2px;
  }
  .message-row.dragging {
    opacity: 0.5;
  }
  .message-row.active {
    box-shadow: inset 3px 0 0 var(--color-accent);
  }
  .message-row:focus-visible {
    outline-offset: -2px;
  }
  
  .message-row.unread .sender-name,
  .message-row.unread .message-subject {
    font-weight: 600;
  }
  
  .account-mark {
    position: absolute;
    top: 6px;
    bottom: 6px;
    right: 2px;
    width: 4px;
    border-radius: 2px;
  }

  .row-lead {
    width: 14px;
    flex: none;
    display: flex;
    justify-content: center;
    padding-top: 6px;
  }

  .unread-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent-bg-color, var(--color-accent));
  }

  .star-btn {
    background: none;
    border: none;
    width: 24px;
    height: 24px;
    margin: -4px 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    cursor: pointer;
    padding: 0;
    border-radius: 50%;
    color: color-mix(in srgb, currentColor 55%, transparent);
    opacity: 0;
    transition: opacity var(--motion-hover) var(--ease-out);
  }

  .message-row:hover .star-btn,
  .message-row:focus-within .star-btn,
  .message-row.selected .star-btn,
  .star-btn:focus-visible,
  .star-btn.starred {
    opacity: 1;
  }

  .star-btn:hover {
    background: var(--color-hover);
  }

  .star-btn.starred {
    color: var(--color-star);
  }

  @media (hover: none) {
    .star-btn { opacity: 1; }
  }

  .message-info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
    overflow: hidden;
  }
  
  .message-top {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  
  .sender-name {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    color: var(--color-text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .attachment-flag {
    display: inline-flex;
    flex: none;
    color: var(--color-text-secondary);
  }

  .message-date {
    font-size: 11px;
    color: var(--color-text-secondary);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    flex-shrink: 0;
  }
  
  .message-subject {
    font-size: 12px;
    color: var(--color-text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  
  .message-preview {
    font-size: 11px;
    color: var(--color-text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  
  
    @media (max-width: 768px) {
    .message-row {
      padding: 6px 10px 6px 4px;
    }
  }
</style>
