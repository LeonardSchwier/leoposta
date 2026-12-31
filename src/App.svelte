<script lang="ts">
  import DeliveryNotices from './components/DeliveryNotices.svelte'
  import DamagedFilesNotice from './components/DamagedFilesNotice.svelte'
  import { createDebouncer, after } from './lib/debounce'
  import { toastController } from './lib/toastTimer'
  import ScheduledMail from './components/ScheduledMail.svelte'
  import GnupgConsent from './components/GnupgConsent.svelte'
  import { onMount, tick } from 'svelte'
  import { layout, startLayout } from './lib/layout'
  import PaneTitle from './components/PaneTitle.svelte'
  import Icon from './components/Icon.svelte'
  import { watchReminders, keepReminderCards, remindersChanged } from './lib/reminders'
  import { loadReminderSources } from './lib/loadReminders'
  import ReminderBanner from './components/ReminderBanner.svelte'
  import './app.css'
  import Sidebar from './components/Sidebar.svelte'
  import MessageList from './components/MessageList.svelte'
  import MessageView from './components/MessageView.svelte'
  import Compose from './components/Compose.svelte'
  import CommandPalette from './components/CommandPalette.svelte'
  import { type PaletteCommand } from './components/CommandPalette.svelte'
  import type { IconName } from './lib/icons'
  import Settings from './components/Settings.svelte'
  import Outbox from './components/Outbox.svelte'
  import ShortcutsDialog from './components/ShortcutsDialog.svelte'
  import StatusPage from './components/StatusPage.svelte'
  import AboutDialog from './components/AboutDialog.svelte'
  import Calendar from './components/Calendar.svelte'
  import Contacts from './components/Contacts.svelte'
  import Tasks from './components/Tasks.svelte'
  import Toast, { type ToastAction } from './components/Toast.svelte'
  import type { SentInfo } from './lib/sentInfo'
  import { loadPreferences, preferences } from './lib/preferences'
  import { syncShellSpellcheck } from './lib/spell'
  import { takeBack } from './lib/reopenInCompose'
  import { openDownload, relaunchApp, tauriInvoke } from './lib/shell'
  import SaveDialog from './components/SaveDialog.svelte'
  import { saveRequest, folderLabel } from './lib/saveRequest'
  import { restartNeeded, dueForCheck } from './lib/updateCheck'
  import { offlineStatus, connectOfflineStatus, disconnectOfflineStatus, headerLine, newFailureNotice } from './lib/offlineStatus'
  import Banner from './components/Banner.svelte'
  import { pwaUpdate, watchPwaUpdates, checkPwaUpdate } from './lib/pwaUpdate'
  import HeaderBar from './components/HeaderBar.svelte'
  import { type Folder, type MailMessage, store, getState, setActiveAccount, setFolders, setActiveFolder, selectMessage, setMessages, setError, setIsLoading, updateMessage, deleteMessages, extendSelectionTo, toggleSelection, clearCompose, focusAccountOf, listScope, showAllInboxes, setComposeAccount, setComposing, setComposeTo, setComposeCc, setComposeBcc, setComposeSubject, setComposeBody, setComposeDraft, bootstrapRefreshMode } from './store'
  import { startReply } from './lib/reply'
  import { startRefresh, stopRefresh } from './refresh'
  import { loadAccounts, rememberActiveAccount } from './lib/accountsBootstrap'
  import { createNewMailNotifier, newMailSwitch, openNewMailStream, showNotification } from './lib/newMailNotify'
  import { get } from 'svelte/store'
  import { globalShortcut, isKeyRepeat, modalOpen } from './lib/shortcuts'
  import { loadMessageBody, keepLoadedBodies } from './lib/openMessage'
  import { ApiError, MailAPI, NewMailAPI } from './api'
  import MovePicker from './components/MovePicker.svelte'
  import { runMessageAction, applyPendingActions, isBusy, QUEUED_NOTE, hasFlag, takeFlag, type MessageAction, type UndoMove } from './lib/messageActions'
  import { batchNote, undoNote } from './lib/undo'
  import { encodeBase64, type OutboundAttachment } from './lib/attachments'
  import { flushQueue, releaseHeldMessages, queueCount, QUEUE_CHANGED } from './lib/offlineQueue'
  import { splitter } from './lib/splitHandle'
  import { specialFolderPath } from './lib/specialFolders'
  import { isSameOrBelow, movedPath } from './lib/folderTree'
  import { ownerOf, sameOwner } from './lib/mailRef'
  import { mailUnavailable, loadInboxes, syncSources, visibleMessages, hasMoreMessages, inboxNotice, inboxProblems, type InboxPage, type InboxSource } from './lib/unifiedInbox'
  import { appendNextPage, createListLoads, keepOlderPages, mergeRefreshed } from './lib/listSync'

  let activeView = $state('')
  let appMode = $state<'mail' | 'calendar' | 'contacts' | 'tasks'>('mail')
  let showSettings = $state(false)
  let settingsPage = $state<'accounts' | 'offline'>('accounts')
  let showShortcuts = $state(false)
  let showAbout = $state(false)
  let primaryMenuOpen = $state(false)
  let searchQuery = $state('')
  let toast = $state('')
  let queuedCount = $state(0)
  let showOutbox = $state(false)
  let showScheduled = $state(false)
  let online = $state(typeof navigator === 'undefined' ? true : navigator.onLine)
  let draining = $state(false)
  let showPalette = $state(false)

  const stopLayout = startLayout(window)
  let sidebarOpen = $state(false)
  const collapsed = $derived($layout !== 'wide')
  const drawer = $derived(collapsed && sidebarOpen)
  const narrow = $derived($layout === 'narrow')
  let drawerOpener: HTMLElement | null = null

  async function openSidebar() {
    drawerOpener = document.activeElement as HTMLElement | null
    sidebarOpen = true
    await tick()
    const current = document.querySelector<HTMLElement>('.sidebar .folder-item.active, .sidebar .folder-row.active .folder-open')
    ;(current ?? document.querySelector<HTMLElement>('.sidebar .folder-item'))?.focus()
  }

  function closeSidebar() {
    if (!sidebarOpen) return
    sidebarOpen = false
    primaryMenuOpen = false
    void tick().then(() => {
      const at = document.activeElement
      if (getState().isComposing || modalOpen()) return
      if (drawerOpener?.isConnected && (!at || at === document.body || at.closest('.sidebar'))) drawerOpener.focus()
    })
  }

  async function fromDrawer(show: () => void) {
    if (drawer) {
      const back = drawerOpener
      closeSidebar()
      await tick()
      back?.focus()
    }
    show()
  }

  async function toggleMainMenu() {
    if (modalOpen()) return
    if (collapsed && !sidebarOpen) await openSidebar()
    primaryMenuOpen = !primaryMenuOpen
  }

  const SPLIT_MIN = 280
  const SPLIT_MAX_FRAC = 0.8
  let listWidth = $state(localStorage.getItem('leoposta.listW') || '')

  const listSplit = {
    container: '.content',
    min: SPLIT_MIN,
    maxFraction: SPLIT_MAX_FRAC,
    onResize: (w: number) => { listWidth = w + 'px' },
    onEnd: () => { try { localStorage.setItem('leoposta.listW', listWidth) } catch {} },
  }

  const SIDEBAR_MIN = 180
  const SIDEBAR_MAX_FRAC = 0.4
  let sidebarWidth = $state(localStorage.getItem('leoposta.sidebarW') || '')

  const sidebarSplit = {
    container: '.app',
    min: SIDEBAR_MIN,
    maxFraction: SIDEBAR_MAX_FRAC,
    onResize: (w: number) => { sidebarWidth = w + 'px' },
    onEnd: () => { try { localStorage.setItem('leoposta.sidebarW', sidebarWidth) } catch {} },
  }

  const mainTitle = $derived.by(() => {
    if (appMode === 'calendar') return 'Calendar'
    if (appMode === 'contacts') return 'Contacts'
    if (appMode === 'tasks') return 'Tasks'
    if (searchQuery) return 'Search'
    if ($store.unified) return 'All Inboxes'
    const id = $store.activeFolder
    const folder = $store.folders.find((f) => f.id === id)
    if (id === 'INBOX') return 'Inbox'
    return folder?.name || id
  })
  const offlineLine = $derived(headerLine($offlineStatus))
  const mainSubtitle = $derived.by(() => {
    const unseen = $store.folders.find((f) => f.id === $store.activeFolder)?.unseen ?? 0
    return appMode === 'mail' && !searchQuery && !$store.unified && unseen > 0 ? `${unseen} unread` : ''
  })

  function togglePalette() {
    showPalette = !showPalette
  }

  function viewLabel(view: string): string {
    const map: Record<string, string> = {
      inbox: 'Inbox', sent: 'Sent', drafts: 'Drafts',
      trash: 'Trash', archive: 'Archive',
      calendar: 'Calendar', contacts: 'Contacts', tasks: 'Tasks',
    }
    return map[view] || view
  }

  const PALETTE_ICONS: Record<string, IconName> = { inbox: 'inbox', sent: 'send', drafts: 'edit', trash: 'trash', archive: 'archive' }
  let paletteCommands = $derived.by((): PaletteCommand[] => {
    const s = $store
    const cmds: PaletteCommand[] = [
      { id: 'new', label: 'New Message', hint: 'n', icon: 'compose', run: () => openCompose() },
      { id: 'settings', label: 'Open Preferences', icon: 'general', run: () => { void fromDrawer(() => { showSettings = true }) } },
      { id: 'shortcuts', label: 'Keyboard Shortcuts', icon: 'keyboard', run: () => { void fromDrawer(() => { showShortcuts = true }) } },
      { id: 'about', label: 'About Leoposta', icon: 'about', run: () => { void fromDrawer(() => { showAbout = true }) } },
      { id: 'calendar', label: 'Go to Calendar', icon: 'calendar', run: () => handleFolderSelect('calendar', 'view') },
      { id: 'contacts', label: 'Go to Contacts', icon: 'contacts', run: () => handleFolderSelect('contacts', 'view') },
      { id: 'tasks', label: 'Go to Tasks', icon: 'tasks', run: () => handleFolderSelect('tasks', 'view') },
    ]
    if (s.accounts.length > 1) cmds.push({ id: 'view:all', label: 'Go to All Inboxes', icon: 'inbox', run: () => handleFolderSelect('all', 'view') })
    const views = ['inbox', 'sent', 'drafts', 'trash', 'archive']
    for (const v of views) {
      cmds.push({ id: 'view:' + v, label: 'Go to ' + viewLabel(v), icon: PALETTE_ICONS[v], run: () => handleFolderSelect(v, 'view') })
    }
    for (const f of s.folders) {
      cmds.push({ id: 'folder:' + f.id, label: 'Go to ' + (f.name || f.id), icon: 'folder', run: () => handleFolderSelect(f.id) })
    }
    const selected = s.selectedMessageId
    for (const m of s.messages.slice(0, 40)) {
      cmds.push({
        id: 'msg:' + m.id,
        label: m.subject || m.from || '(no subject)',
        hint: m.from || m.id,
        icon: selected === m.id ? 'read' : 'unread',
        run: () => { closeSidebar(); if (appMode !== 'mail') { activeView = ''; setAppMode('mail') } handleSelectMessage(m.id) },
      })
    }
    return cmds
  })

  let toastAction = $state<ToastAction | null>(null)
  let toastSecondary = $state<ToastAction | null>(null)
  let toastProgressMs = $state(0)
  let offlineNote = $state<string | null>(null)

  let lastUpdateCheck: number | null = null
  let updateReady = $state<string | null>(null)
  let updatePutOff = ''
  let restartProblem = $state('')
  async function checkForUpdate() {
    if (!dueForCheck(Date.now(), lastUpdateCheck)) return
    lastUpdateCheck = Date.now()
    if (!tauriInvoke(window)) {
      checkPwaUpdate()
      return
    }
    try {
      updateReady = restartNeeded(await MailAPI.version(), updatePutOff)
    } catch {
      lastUpdateCheck = null
    }
  }
  function putOffUpdate() {
    updatePutOff = updateReady || ''
    updateReady = null
    restartProblem = ''
  }
  async function restartIntoUpdate() {
    restartProblem = ''
    try {
      await relaunchApp()
    } catch (e) {
      restartProblem = e instanceof Error ? e.message : String(e)
    }
  }
  function onVisible() {
    if (document.visibilityState !== 'visible') return
    void checkForUpdate()
    recheckLocked()
  }
  function recheckLocked() {
    if (activeMailLocked()) void loadAccounts()
  }
  const setToast = toastController((m) => { toast = m; if (!m) { toastAction = null; toastSecondary = null; toastProgressMs = 0 } })
  function showToast(message: string, ms?: number) {
    toastAction = null
    toastSecondary = null
    toastProgressMs = 0
    setToast(message, ms)
  }
  function showActionToast(message: string, action: ToastAction, ms = 5000, secondary: ToastAction | null = null, progressMs = 0) {
    toastAction = action
    toastSecondary = secondary
    toastProgressMs = progressMs
    setToast(message, ms)
  }
  function dismissToast() {
    toast = ''
    toastAction = null
    toastSecondary = null
    toastProgressMs = 0
  }

  function refreshQueueCount() {
    queueCount().then(c => queuedCount = c).catch(() => {})
  }

  async function drainOutbox() {
    if (draining) return
    draining = true
    try {
      const count = await queueCount().catch(() => null)
      if (count !== null) {
        queuedCount = count
        const { sent, failed, unsure, rejected, draftCleanupPending } = await flushQueue()
        refreshQueueCount()
        const notices = []
        if (draftCleanupPending) notices.push('Some discarded drafts could not be removed yet. They will be retried on reconnection.')
        if (sent > 0) notices.push(`${sent} queued message${sent > 1 ? 's' : ''} sent`)
        if (failed > 0) notices.push(`${failed} queued message${failed > 1 ? 's' : ''} failed · open the unsent badge to review`)
        if (unsure) notices.push(`${unsure} queued message${unsure > 1 ? 's wait' : ' waits'} for your decision · open the unsent badge`)
        if (rejected?.length) notices.push(`The server refused: ${rejected.join(', ')}`)
        if (notices.length) showToast(notices.join(' · '), rejected?.length || unsure ? 10000 : failed ? 5000 : undefined)
      }
    } catch {
      showToast('Could not read the outbox. Reopen Leoposta to try again.')
    } finally {
      draining = false
    }
  }

  async function handleOnline() {
    online = true
    syncNewMail()
    if (!accountsReachable) {
      const { reachable } = await loadAccounts()
      accountsReachable = reachable
    }
    await drainOutbox()
    if (getState().unified) {
      setError(null)
      loadMessages('INBOX', { background: true })
    } else if (waitingForLiveMail) {
      setError(null)
      loadMessages(getState().activeFolder)
    }
  }

  const SPECIAL_FALLBACKS: Record<string, string> = {
    Sent: '\\Sent', Drafts: '\\Drafts', Archive: '\\Archive', Junk: '\\Junk', Trash: '\\Trash'
  }
  function followRealSpecialFolder(folders: Folder[]) {
    const active = getState().activeFolder
    const use = SPECIAL_FALLBACKS[active]
    if (!use || folders.some((f) => f.id === active)) return
    const real = specialFolderPath(folders, use, active)
    if (real === active) return
    startFolder(real)
    loadMessages(real)
  }

  function mailAccount() {
    const s = getState()
    return s.accounts.find((a) => a.id === s.activeAccountId)
  }

  const activeMailLocked = () => !!mailAccount()?.passwordLocked
  const activeAccountKey = () => `${getState().activeAccountId}|${activeMailLocked()}|${!!mailAccount()?.cachedMail}`

  async function loadFolders() {
    if (mailUnavailable(mailAccount())) return
    const account = getState().activeAccountId
    try {
      const data = await MailAPI.folders()
      if (data.folders && getState().activeAccountId === account) {
        setFolders(data.folders)
        followRealSpecialFolder(data.folders)
      }
    } catch (e) {
      if (navigator.onLine) console.error('Failed to load folders:', e)
    }
  }

  let waitingForLiveMail = false

  const listLoads = createListLoads(setIsLoading)

  let ascending = $state(false)
  let displayedOrder = false

  function toggleDateOrder() {
    ascending = !ascending
    searchDebounce.cancel()
    void loadMessages(getState().activeFolder)
  }

  function byDate(a: MailMessage, b: MailMessage) {
    return (ascending ? 1 : -1) * (Date.parse(a.date) - Date.parse(b.date))
  }

  const PAGE = 50
  let listTotal = $state(0)
  let loadingMore = $state(false)

  function clearListStatus() {
    listTotal = 0
    offlineNote = null
    displayedOrder = ascending
  }

  function startFolder(folder: string) {
    clearListStatus()
    setActiveFolder(folder)
  }

  function showListSource(offline: boolean) {
    if (waitingForLiveMail && !offline) MailAPI.offlineSync().catch(() => {})
    waitingForLiveMail = offline
    offlineNote = offline ? 'Offline — showing the copy on this computer' : null
  }

  let actionEpoch = 0

  let inboxes: InboxSource[] = []
  let inboxShown = new Set<string>()
  let inboxMore = $state(false)
  let inboxNote = $state<string | null>(null)

  async function loadAllInboxes(page: InboxPage) {
    if (page === 'refresh' && listLoads.deferRefresh(() => {
      if (getState().unified) void loadAllInboxes('refresh')
    })) return
    const load = listLoads.begin({ foreground: page === 'first', paging: page === 'next' })
    if (page === 'first') {
      inboxShown = new Set()
      inboxes = []
      inboxMore = false
    }
    const current = load.current
    const epoch = actionEpoch
    try {
      const data = await loadInboxes(getState().accounts, page === 'first' ? [] : syncSources(inboxes, inboxShown, getState().messages), page,
        (email, offset) => MailAPI.messagesOf(email, 'INBOX', PAGE, offset))
      if (!current() || !getState().unified) return
      if (page === 'refresh' && epoch !== actionEpoch) return
      if (page === 'next' && epoch !== actionEpoch) return await loadAllInboxes('next')
      const prev = getState().messages
      const present = new Set(prev.map((m) => m.id))
      inboxes = syncSources(data.sources, inboxShown, prev, true)
        .map((s) => ({ ...s, messages: s.messages.filter((m) => present.has(m.id) || !isBusy(m.id)) }))
      const visible = visibleMessages(inboxes)
      const failed = inboxes.every((s) => s.error) && visible.length === 0
      setMessages(page === 'first' ? keepLoadedBodies(prev, visible) : mergeRefreshed(prev, visible), 'all inboxes')
      inboxShown = new Set(visible.map((m) => m.id))
      inboxMore = hasMoreMessages(inboxes)
      inboxNote = failed ? null : inboxNotice(inboxes)
      setError(failed ? inboxProblems(inboxes) : null)
      if (data.ruleActions > 0) loadFolders()
    } finally {
      load.finish()
    }
  }

  async function loadMoreInboxes() {
    if (loadingMore) return
    loadingMore = true
    try {
      await loadAllInboxes('next')
    } finally {
      loadingMore = false
    }
  }

  function refreshAllInboxes() {
    if (getState().unified && appMode === 'mail' && getState().refreshInterval !== 'off') loadAllInboxes('refresh')
  }

  let selectionSeen: string | null = null
  let accountsSeen = ''
  function followAllInboxes() {
    const s = getState()
    const emails = s.accounts.map((a) => a.email).join()
    const accountsChanged = emails !== accountsSeen
    accountsSeen = emails
    const selected = s.selectedMessageId
    const selectionChanged = selected !== selectionSeen
    selectionSeen = selected
    if (!s.unified) return
    if (s.accounts.length < 2) handleFolderSelect('inbox', 'view')
    else if (accountsChanged) loadAllInboxes('refresh')
    else if (selectionChanged && selected) focusAccountOf(selected)
  }

  function loadedCount() {
    return getState().messages.filter(m => !m.outside).length
  }

  async function reloadRange(folder: string, current: () => boolean, wanted: number) {
    const batch = 200
    const order = ascending
    const data = await MailAPI.messages(folder, Math.min(batch, wanted), 0, order)
    if (!current() || !data.messages || wanted <= PAGE) return data
    const rows = [...data.messages]
    const seen = new Set(rows.map(m => m.id))
    const total = data.total ?? rows.length
    const limit = Math.min(total, wanted)
    while (rows.length < limit) {
      const next = await MailAPI.messages(folder, Math.min(batch, limit - rows.length), rows.length, order)
      if (!current()) return data
      const page = next.messages
      if (page) for (const row of page) seen.add(row.id)
      if (!!next.offline !== !!data.offline || next.total !== total || !page?.length || seen.size !== rows.length + page.length) {
        throw new Error('The folder changed while it was loading. Refresh to try again.')
      }
      rows.push(...page)
    }
    return { ...data, messages: rows }
  }

  async function loadMessages(folder: string, { background = false } = {}) {
    if (getState().unified) return loadAllInboxes(background ? 'refresh' : 'first')
    if (mailUnavailable(mailAccount())) return
    if (searchQuery) return runSearch(searchQuery)
    const scope = listScope()
    if (background && listLoads.deferRefresh(() => {
      if (listScope() === scope && getState().activeFolder === folder) void loadMessages(folder, { background: true })
    })) return
    const load = listLoads.begin({ foreground: !background })
    const epoch = actionEpoch
    const current = () => load.current() && listScope() === scope && getState().activeFolder === folder
      && (!background || epoch === actionEpoch)
    try {
      const recheck = background && ascending && displayedOrder && !waitingForLiveMail
      const data = recheck
        ? await reloadRange(folder, current, Math.max(PAGE, Math.ceil(loadedCount() / PAGE) * PAGE))
        : await MailAPI.messages(folder, PAGE, 0, ascending)
      if (!current()) return
      if (data.messages) {
        if ((data.ruleActions ?? 0) > 0) loadFolders()
        const total = typeof data.total === 'number' ? data.total : data.messages.length
        const prev = getState().messages
        const offline = data.offline === true
        const refresh = background && listTotal > 0 && displayedOrder === ascending && offline === waitingForLiveMail
        const page = refresh && !recheck ? keepOlderPages(prev, data.messages, total, ascending, listTotal) : data.messages
        const visible = applyPendingActions(page)
        const rows = refresh ? mergeRefreshed(prev, visible) : keepLoadedBodies(prev, visible)
        setMessages(rows.sort(byDate), refresh ? 'list refresh' : 'list load', {
          trimSelection: true, showMissing: refresh && !offline && page.length >= total
        })
        listTotal = total
        displayedOrder = ascending
        showListSource(offline)
        setError(null)
      }
    } catch (e) {
      if (!current()) return
      ascending = displayedOrder
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      load.finish()
    }
  }

  async function loadMore() {
    if (getState().unified) return loadMoreInboxes()
    if (loadingMore || searchQuery || displayedOrder !== ascending) return
    const folder = getState().activeFolder
    const scope = listScope()
    const load = listLoads.begin({ paging: true })
    const current = () => load.current() && listScope() === scope && getState().activeFolder === folder && !searchQuery
    loadingMore = true
    const epoch = actionEpoch
    let stale = false
    try {
      const offset = loadedCount()
      const data = await MailAPI.messages(folder, PAGE, offset, ascending)
      if (!current() || !data.messages) return
      stale = epoch !== actionEpoch
      if (stale) return
      const changed = typeof data.total === 'number' && data.total !== listTotal
      if (changed || (data.offline === true) !== waitingForLiveMail) {
        const fresh = await reloadRange(folder, () => current() && epoch === actionEpoch, offset + PAGE)
        if (!current() || !fresh.messages) return
        stale = epoch !== actionEpoch
        if (stale) return
        if ((fresh.ruleActions ?? 0) > 0) loadFolders()
        const previous = getState().messages
        const rows = mergeRefreshed(previous, applyPendingActions(fresh.messages))
        setMessages(rows.sort(byDate), 'changed folder during paging', { trimSelection: true })
        listTotal = fresh.total ?? rows.length
        showListSource(fresh.offline === true)
      } else {
        const previous = getState().messages
        const busy = new Set(previous.filter(m => isBusy(m.id)).map(m => m.id))
        setMessages(appendNextPage(previous, applyPendingActions(data.messages), busy).sort(byDate), 'next page')
        if (data.messages.length === 0) listTotal = loadedCount()
      }
      setError(null)
    } catch (e) {
      if (current()) setError(e instanceof Error ? e.message : String(e))
    } finally {
      loadingMore = false
      if (stale) void loadMore()
      load.finish()
    }
  }

  const searchDebounce = createDebouncer(250)

  function handleSearch(query: string) {
    searchDebounce.cancel()
    if (!query.trim()) {
      if (searchQuery) {
        searchQuery = ''
        loadMessages(getState().activeFolder)
      }
      return
    }
    searchQuery = query
    searchDebounce.run(() => runSearch(query))
  }

  async function runSearch(query: string) {
    if (mailUnavailable(mailAccount())) return
    const load = listLoads.begin()
    const current = load.current
    try {
      const data = await MailAPI.search(query, getState().activeFolder, ascending)
      if (!current() || searchQuery !== query) return
      if (data.messages) {
        setMessages(keepLoadedBodies(getState().messages, data.messages), 'search')
        listTotal = 0
        displayedOrder = ascending
        showListSource(data.offline === true)
        if (getState().selectedMessageId && !data.messages.some((m) => m.id === getState().selectedMessageId)) selectMessage(null)
      }
      setError(null)
    } catch (e) {
      if (!current() || searchQuery !== query) return
      ascending = displayedOrder
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      load.finish()
    }
  }

  const newMail = createNewMailNotifier({
    openStream: (onEvent) => openNewMailStream(NewMailAPI.stream())((event) => {
      onEvent(event)
      if (event.folder === 'INBOX') refreshAllInboxes()
    }),
    show: (notification, onClick) => showNotification(notification, onClick),
    open: openNewMail
  })
  function openNewMail(email: string, folder: string) {
    const account = getState().accounts.find((a) => a.email === email)
    if (!account) return
    showSettings = false
    if (account.id !== getState().activeAccountId) setActiveAccount(account.id)
    handleFolderSelect(folder)
  }

  function syncNewMail() {
    NewMailAPI.settings().then((s) => newMailSwitch.set(s.enabled === true)).catch((e) => console.warn('[leoposta] notification settings not loaded:', e))
  }

  function refreshNow() {
    if (get(newMailSwitch)) NewMailAPI.check().catch(() => {})
    loadFolders()
    if (searchQuery) runSearch(searchQuery)
    else loadMessages(getState().activeFolder, { background: true })
  }

  function noteQueued(r: { queued?: boolean } | undefined) {
    if (r?.queued === true) showToast(QUEUED_NOTE)
  }

  function handleNewFolder() {
    const name = prompt('New folder name:')
    if (name?.trim()) {
      MailAPI.addFolder(name.trim()).then((r) => { noteQueued(r); return loadFolders() }).catch(e => setError(e.message))
    }
  }

  function handleNewSubFolder(parentId: string) {
    const parent = getState().folders.find(f => f.id === parentId)
    const name = prompt(`New subfolder in "${parent?.name || parentId}":`)
    if (name?.trim()) {
      MailAPI.addFolder(name.trim(), parentId).then((r) => { noteQueued(r); return loadFolders() }).catch(e => setError(e.message))
    }
  }

  async function handleRenameFolder(folder: Folder): Promise<string | null> {
    const current = folder.name || folder.id
    const name = prompt(`Rename folder "${current}" to:`, current)
    if (!name?.trim() || name.trim() === current) return null
    try {
      const renamed = await MailAPI.renameFolder(folder.id, name.trim())
      noteQueued(renamed)
      const { path } = renamed
      const active = getState().activeFolder
      if (isSameOrBelow(active, folder.id, folder.delimiter)) {
        handleFolderSelect(movedPath(active, folder.id, path, folder.delimiter))
      }
      await loadFolders()
      return path
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return null
    }
  }

  function handleDeleteFolder(folder: Folder) {
    const hasChildren = getState().folders.some(f => f.id !== folder.id && isSameOrBelow(f.id, folder.id, folder.delimiter))
    const what = hasChildren ? 'its subfolders and all their messages' : 'all its messages'
    if (!confirm(`Delete folder "${folder.name || folder.id}" with ${what}? This cannot be undone.`)) return
    MailAPI.deleteFolder(folder.id).then((r) => {
      noteQueued(r)
      if (isSameOrBelow(getState().activeFolder, folder.id, folder.delimiter)) handleFolderSelect('inbox', 'view')
      return loadFolders()
    }).catch(e => setError(e.message))
  }

  function handleFolderSelect(folder: string, kind: 'view' | 'folder' = 'folder') {
    closeSidebar()
    const view = kind === 'view' ? folder : ''
    if (view === 'scheduled') { showScheduled = true; return }
    searchDebounce.cancel()
    searchQuery = ''
    if (view === 'all') {
      activeView = ''
      setAppMode('mail')
      waitingForLiveMail = false
      clearListStatus()
      showAllInboxes()
      loadMessages('INBOX')
      return
    }
    activeView = view
    if (view === 'calendar') { setAppMode('calendar'); return }
    if (view === 'contacts') { setAppMode('contacts'); return }
    if (view === 'tasks') { setAppMode('tasks'); return }
    setAppMode('mail')
    const folders = getState().folders
    const mapping: Record<string, string> = {
      'inbox': 'INBOX',
      'sent': specialFolderPath(folders, '\\Sent', 'Sent'),
      'drafts': specialFolderPath(folders, '\\Drafts', 'Drafts'),
      'trash': specialFolderPath(folders, '\\Trash', 'Trash'),
      'archive': specialFolderPath(folders, '\\Archive', 'Archive')
    }
    const imapFolder = mapping[view] || folder
    startFolder(imapFolder)
    loadMessages(imapFolder)
  }

  async function openElsewhere(message: MailMessage) {
    const folder = message.folder
    searchDebounce.cancel()
    searchQuery = ''
    activeView = ''
    setAppMode('mail')
    startFolder(folder)
    const account = getState().activeAccountId
    await loadMessages(folder)
    if (getState().activeFolder !== folder || getState().activeAccountId !== account) return
    if (!getState().messages.some((m) => m.id === message.id)) setMessages([...getState().messages, { ...message, outside: true }], 'list load')
    handleSelectMessage(message.id, true)
  }

  async function handleDraftSaved(folder: string, queued?: boolean) {
    showToast(queued ? QUEUED_NOTE : 'Draft saved')
    await loadFolders()
    if (getState().activeFolder === folder) loadMessages(folder)
  }

  function reviewDelivery(email: string) {
    const owner = getState().accounts.find((a) => a.email.toLowerCase() === email.toLowerCase())
    if (owner && owner.id !== getState().activeAccountId) setActiveAccount(owner.id)
    showScheduled = true
  }

  function handleSent(info?: SentInfo) {
    if (info?.undo) {
      const { id, seconds, subject, account } = info.undo
      showActionToast(`Sending “${subject.trim() || '(no subject)'}” in ${seconds} s`,
        { label: 'Undo', run: () => { void undoSend(id, account) } }, seconds * 1000,
        { label: 'Send Now', run: () => { void sendNow(id, account) } }, seconds * 1000)
    }
    if (info?.queued) showToast('The mail server cannot be reached. The message waits on this computer and is sent when it can be reached.', 8000)
    if (info?.rejected?.length) showToast(`Sent, but the server refused: ${info.rejected.join(', ')}`, 8000)
    loadFolders()
    if (isDraftsFolder(getState().activeFolder)) loadMessages(getState().activeFolder)
  }

  async function undoSend(id: string, account?: string) {
    try {
      const full = await MailAPI.scheduledMessage(id, account)
      const notice = await takeBack(id, full)
      if (notice) showToast(notice, 10000)
      loadFolders()
      if (isDraftsFolder(getState().activeFolder)) loadMessages(getState().activeFolder)
    } catch (e) {
      showToast(e instanceof ApiError && (e.status === 409 || e.status === 404)
        ? 'Too late to undo: the message is already on its way'
        : `Could not undo: ${e instanceof Error ? e.message : String(e)}`, 6000)
    }
  }

  async function sendNow(id: string, account?: string) {
    try {
      const r = await MailAPI.sendScheduledNow(id, account)
      showToast(r.rejected?.length ? `Sent, but the server refused: ${r.rejected.join(', ')}` : 'Sent', r.rejected?.length ? 8000 : undefined)
    } catch (e) {
      showToast(e instanceof ApiError && e.status === 409 ? 'Already sent' : `Could not send: ${e instanceof Error ? e.message : String(e)}`, 6000)
    }
  }

  function isDraftsFolder(folder: string): boolean {
    return folder === specialFolderPath(getState().folders, '\\Drafts', 'Drafts')
  }

  function dropMoved(id: string, options?: { selectNext?: boolean }) {
    actionEpoch++
    if (getState().messages.some(m => m.id === id && !m.outside)) listTotal = Math.max(0, listTotal - 1)
    deleteMessages([id], options)
  }

  function messageGone(id: string) {
    dropMoved(id, { selectNext: false })
    showToast('That message no longer exists on the server')
    loadFolders()
  }

  function messageSnoozed(id: string, until: string, moved: boolean, folder: string, scope: string | null) {
    if (listScope() !== scope || getState().activeFolder !== folder) return
    if (moved) dropMoved(id)
    showToast(`Snoozed until ${until}`)
    loadFolders()
  }

  function messageWoken(id: string, folder: string, scope: string | null) {
    if (listScope() !== scope || getState().activeFolder !== folder) return
    dropMoved(id)
    showToast('Moved back')
    loadFolders()
  }

  async function openDraft(id: string, folder: string) {
    selectMessage(null)
    const owner = getState().accounts.find((a) => a.id === getState().activeAccountId)?.email ?? null
    try {
      const data = await MailAPI.message(id, folder)
      const attachments: OutboundAttachment[] = []
      for (const a of (data.attachments || []) as { id?: string, filename?: string, contentType?: string }[]) {
        if (!a.id) continue
        const res = await MailAPI.attachment(id, a.id, folder)
        if (!res.ok) throw new Error(`Could not load the attachment ${a.filename || ''} (${res.status})`)
        attachments.push({
          filename: a.filename || 'attachment',
          content: encodeBase64(await res.arrayBuffer()),
          contentType: a.contentType || 'application/octet-stream'
        })
      }
      clearCompose()
      setComposeAccount(owner)
      setComposeTo(data.to || [])
      setComposeCc(data.cc || [])
      setComposeBcc(data.bcc || [])
      setComposeSubject(data.subject === '(No Subject)' ? '' : (data.subject || ''))
      setComposeBody(data.body || '')
      setComposeDraft({
        uid: id, attachments, bodyHtml: data.bodyHtml,
        inReplyTo: data.inReplyTo, references: data.references?.join(' '), from: data.fromAddress
      })
      setComposing(true)
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) messageGone(id)
      else showToast('Could not open the draft: ' + (e instanceof Error ? e.message : String(e)))
    }
  }

  function handleSelectMessage(id: string, open = false, extend = false) {
    const folder = getState().activeFolder
    if (open && isDraftsFolder(folder)) { void openDraft(id, folder); return }
    if (extend) extendSelectionTo(id)
    else selectMessage(id)
    fetchBody(id)
  }

  type Opening = { read?: 'read' | 'unread', star?: Promise<void> }
  const bodyRequested = new Map<string, Opening>()
  const pendingStars = new Map<string, Promise<void>>()
  let openScope = ''
  const bodyKey = (folder: string, id: string) => `${listScope() ?? ''}\u0000${folder}\u0000${id}`
  function fetchBody(id: string) {
    const folder = getState().activeFolder
    const key = bodyKey(folder, id)
    if (bodyRequested.has(key)) return
    const request: Opening = { star: pendingStars.get(key) }
    bodyRequested.set(key, request)
    const opened = getState().messages.find((m) => m.id === id)
    const wasUnread = !!opened && !hasFlag(opened, '\\Seen')
    loadMessageBody(id, {
      fetchMessage: (mid, f) => MailAPI.message(mid, f),
      context: () => ({ activeFolder: getState().activeFolder, activeAccountId: listScope() }),
      update: (mid, patch) => {
        if (bodyRequested.get(key) !== request) return
        if (request.star && patch.flags) {
          const row = getState().messages.find(m => m.id === mid)
          if (row) patch.flags = takeFlag(patch.flags, row.flags || [], '\\Flagged')
        }
        updateMessage(mid, patch)
      },
      onGone: mid => { if (bodyRequested.get(key) === request) messageGone(mid) }
    }).finally(async () => {
      if (request.read && request.star) await request.star
      if (bodyRequested.get(key) !== request) return
      bodyRequested.delete(key)
      const row = getState().messages.find(m => m.id === id)
      if (!row) return
      if (wasUnread && hasFlag(row, '\\Seen')) loadFolders()
      if (request.read) act(id, request.read)
    })
  }
  let shownInPane: string | null = null
  let startingBatch = false
  function followRemovedSelection() {
    if (startingBatch) return
    const s = getState()
    const scope = bodyKey(s.activeFolder, '')
    if (openScope !== scope) {
      bodyRequested.clear()
      openScope = scope
    }
    const before = shownInPane
    const followed = !!before && before !== s.selectedMessageId && !s.messages.some((m) => m.id === before)
    shownInPane = s.selectedMessageId
    if (followed) loadSelectedBody()
  }
  function loadSelectedBody() {
    const s = getState()
    const m = s.selectedMessageId ? s.messages.find((x) => x.id === s.selectedMessageId) : undefined
    if (!m || m.bodyLoaded || m.loadError || isBusy(m.id) || isDraftsFolder(s.activeFolder)) return
    fetchBody(m.id)
  }

  function act(id: string, action: MessageAction) {
    actMany([id], action)
  }
  let moveUndo: ToastAction | null = null
  function actMany(ids: string[], action: MessageAction) {
    const account = listScope()
    const folder = getState().activeFolder
    const notes: string[] = []
    const undos: UndoMove[] = []
    function start(id: string) {
      const key = bodyKey(folder, id)
      const opening = bodyRequested.get(key)
      if (opening && (action === 'read' || action === 'unread')) {
        opening.read = action
        return Promise.resolve()
      }
      const star = !isBusy(id, folder) && (action === 'star' || action === 'unstar' || action === 'toggleStar')
      actionEpoch++
      const result = runMessageAction(id, action, {
        notify: (t, undo) => { notes.push(t); if (undo) undos.push(undo) },
        changed: () => { loadFolders() },
      }).then(() => {
        actionEpoch++
        if (listScope() === account && getState().activeFolder === folder && !getState().messages.some((m) => m.id === id)) listTotal = Math.max(0, listTotal - 1)
      }).finally(loadSelectedBody)
      if (star) {
        pendingStars.set(key, result)
        if (opening) opening.star = result
        void result.finally(() => { if (pendingStars.get(key) === result) pendingStars.delete(key) })
      }
      return result
    }
    let runs: Promise<void>[]
    startingBatch = true
    try {
      runs = ids.map(start)
    } finally {
      startingBatch = false
      followRemovedSelection()
    }
    void Promise.all(runs).then(() => {
      const note = batchNote(notes)
      if (!note) return
      if (undos.length === 0 || listScope() !== account) { showToast(note); return }
      moveUndo = { label: 'Undo', run: () => { if (listScope() === account) void undoMoves(undos) } }
      showActionToast(note, moveUndo)
    })
  }
  async function undoMoves(moves: UndoMove[]) {
    const results = await Promise.allSettled(moves.map((m) => MailAPI.move(m.uid, m.from, m.to)))
    const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason instanceof Error ? r.reason.message : String(r.reason)] : []))
    loadFolders()
    const open = getState().activeFolder
    if (moves.some((m) => m.to === open || m.from === open)) await loadMessages(open, { background: true })
    showToast(undoNote(moves.length, errors), errors.length ? 6000 : undefined)
  }
  function selectedIdsForAction(): string[] {
    const s = getState()
    const ids = s.selectedIds.length > 0 ? s.selectedIds : s.selectedMessageId ? [s.selectedMessageId] : []
    const visible = new Set(s.messages.map(m => m.id))
    return ids.filter(id => visible.has(id))
  }
  function actOnAllSelected(action: MessageAction) {
    actMany(selectedIdsForAction(), action)
  }
  function moveMessagesTo(ids: string[], target: string) {
    if (target === getState().activeFolder) return
    actMany(ids, { moveTo: target })
  }

  let moveFor = $state<string[] | null>(null)
  function selectionWith(id: string): string[] {
    const ids = getState().selectedIds
    return ids.length > 1 && ids.includes(id) ? ids : [id]
  }
  let otherFolders = $state<Folder[] | null>(null)
  async function requestMove(id: string) {
    const ids = selectionWith(id)
    if (!sameOwner(ids)) { showToast('Select messages of one account to move them'); return }
    const owner = ownerOf(ids[0])
    const foreign = !!owner && owner !== getState().accounts.find((a) => a.id === getState().activeAccountId)?.email
    try {
      otherFolders = foreign ? (await NewMailAPI.foldersOf(owner)).folders ?? [] : null
      moveFor = ids
    } catch (e) {
      showToast('Could not load the folders: ' + (e instanceof Error ? e.message : String(e)))
    }
  }
  function toggleFlagOnSelected(flag: string, set: MessageAction, unset: MessageAction) {
    const ids = selectedIdsForAction()
    const { messages, activeFolder } = getState()
    const every = messages.filter(m => ids.includes(m.id)).every(m => {
      const opening = bodyRequested.get(bodyKey(activeFolder, m.id))
      if (opening && flag === '\\Seen') return opening.read !== 'unread'
      return hasFlag(m, flag)
    })
    actMany(ids, every ? unset : set)
  }

  function openCompose() {
    closeSidebar()
    setComposing(true)
  }

  function handleReplyKeyboard() {
    const s = getState()
    const msg = s.messages.find(m => m.id === s.selectedMessageId)
    if (!msg) return
    void startReply(msg, 'reply')
  }

  function isTyping(e: KeyboardEvent): boolean {
    const t = e.target as HTMLElement
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return true
    if (getState().isComposing || showSettings || showShortcuts || showAbout || showOutbox || showScheduled || drawer) return true
    if (modalOpen()) return true
    return false
  }

  function handleKeydown(e: KeyboardEvent) {
    const key = e.key.toLowerCase()
    const global = globalShortcut(e, isTyping(e))
    if (e.key === 'Escape' && showPalette) {
      e.preventDefault()
      showPalette = false
      return
    }
    if (e.key === 'Escape' && drawer && !modalOpen()) {
      e.preventDefault()
      closeSidebar()
      return
    }
    if (global === 'palette') {
      e.preventDefault()
      togglePalette()
      return
    }
    if (global === 'help') {
      e.preventDefault()
      void fromDrawer(() => { showShortcuts = true })
      return
    }
    if (global === 'preferences') {
      e.preventDefault()
      void fromDrawer(() => { showSettings = true })
      return
    }
    if (global === 'menu') {
      e.preventDefault()
      void toggleMainMenu()
      return
    }
    const isN = key === 'n'
    const typing = isTyping(e)
    const wantsNewMessage = !e.altKey && (((e.ctrlKey || e.metaKey) && isN) || (!typing && isN && !e.ctrlKey && !e.metaKey))
    if (wantsNewMessage && !getState().isComposing && !modalOpen()) {
      e.preventDefault()
      openCompose()
      return
    }

    if (appMode !== 'mail' || isTyping(e)) return
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (moveFor) return

    const s = getState()
    const msgs = s.messages
    if ((e.key === 'j' || e.key === 'k' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      if (msgs.length === 0) return
    }
    if (showPalette) return
    const idx = msgs.findIndex(m => m.id === s.selectedMessageId)

    switch (e.key) {
      case 'j':
      case 'ArrowDown': {
        e.preventDefault()
        const next = idx < msgs.length - 1 ? idx + 1 : 0
        handleSelectMessage(msgs[next].id, false, e.shiftKey)
        break
      }
      case 'k':
      case 'ArrowUp': {
        e.preventDefault()
        const prev = idx > 0 ? idx - 1 : msgs.length - 1
        handleSelectMessage(msgs[prev].id, false, e.shiftKey)
        break
      }
      case 'c':
        e.preventDefault()
        openCompose()
        break
      case 'r':
        e.preventDefault()
        handleReplyKeyboard()
        break
      case 'a':
        e.preventDefault()
        if (!isKeyRepeat(e)) actOnAllSelected('archive')
        break
      case 'd':
      case 'Delete':
        e.preventDefault()
        if (!isKeyRepeat(e)) actOnAllSelected('delete')
        break
      case 's':
        e.preventDefault()
        toggleFlagOnSelected('\\Flagged', 'star', 'unstar')
        break
      case 'u':
        e.preventDefault()
        toggleFlagOnSelected('\\Seen', 'read', 'unread')
        break
      case 'v':
        e.preventDefault()
        if (s.selectedMessageId) requestMove(s.selectedMessageId)
        break
      case '/': {
        e.preventDefault()
        after(0, () => {
          const el = document.querySelector('[data-search-input]') as HTMLInputElement | null
          if (el) { el.focus({ preventScroll: true }); el.select() }
        })
        break
      }
      case 'Escape':
        e.preventDefault()
        if (s.selectedMessageId) selectMessage(null)
        break
      default:
        break
    }
  }

  let prevAccountId = $store.activeAccountId
  let prevAccountKey = ''
  let stopRememberingAccount: () => void = () => {}
  let accountsLoaded = $state(false)
  let accountsReachable = $state(true)
  const firstRun = $derived(accountsLoaded && accountsReachable && $store.accounts.length === 0)
  const mailShown = $derived(!firstRun && appMode === 'mail')
  function onActiveAccountChange(current: string | null) {
    const key = activeAccountKey()
    if (!accountsLoaded) { prevAccountId = current; return }
    if (current === prevAccountId && key === prevAccountKey) return
    prevAccountId = current
    prevAccountKey = key
    if (getState().unified) {
      setFolders([])
      if (current != null) loadFolders()
      return
    }
    if (moveUndo && toastAction?.run === moveUndo.run) dismissToast()
    searchDebounce.cancel()
    waitingForLiveMail = false
    clearListStatus()
    if (current == null) {
      listLoads.begin().finish()
      setFolders([])
      setMessages([])
      selectMessage(null)
      return
    }
    activeView = appMode === 'mail' ? '' : appMode
    searchQuery = ''
    setActiveFolder('INBOX')
    if (activeMailLocked()) {
      listLoads.begin().finish()
      setFolders([])
      setMessages([])
      selectMessage(null)
      setError(null)
      if (mailUnavailable(mailAccount())) return
    }
    loadFolders()
    loadMessages('INBOX')
  }

  onMount(() => {
    bootstrapRefreshMode()
    const released = releaseHeldMessages().catch(() => {})
    loadAccounts().then(async ({ accounts, reachable }) => {
      await released
      prevAccountId = getState().activeAccountId
      prevAccountKey = activeAccountKey()
      stopRememberingAccount = rememberActiveAccount()
      accountsReachable = reachable
      accountsLoaded = true
      if (reachable) loadPreferences().catch((e) => console.warn('[leoposta] preferences not loaded, using the defaults:', e))
      if (reachable && navigator.onLine) drainOutbox()
      if (reachable) syncNewMail()
      if (accounts.length || !reachable) {
        loadFolders()
        loadMessages('INBOX')
      }
    })
    refreshQueueCount()
    window.addEventListener('online', handleOnline)
    const handleOffline = () => { online = false; refreshQueueCount() }
    window.addEventListener('offline', handleOffline)
    window.addEventListener(QUEUE_CHANGED, refreshQueueCount)
    window.addEventListener('keydown', handleKeydown)
    if (!tauriInvoke(window)) watchPwaUpdates()
    const stopInboxes = store.subscribe(followAllInboxes)
    const stopDrawer = layout.subscribe(() => { sidebarOpen = false; primaryMenuOpen = false })
    const stopComposeDrawer = store.subscribe((s) => { if (s.isComposing) closeSidebar() })
    const stopBodies = store.subscribe(followRemovedSelection)
    const stopAccountWatch = store.subscribe((s) => { onActiveAccountChange(s.activeAccountId); syncRefresh(); syncReminders(s.accounts.map((a) => a.email).join()) })
    const stopSpell = syncShellSpellcheck(preferences)
    const stopNewMail = newMailSwitch.subscribe((enabled) => newMail.apply(enabled))
    const stopCards = keepReminderCards()
    const stopReminders = watchReminders({
      load: (from, to) => loadReminderSources(getState().accounts.map((a) => a.email), from, to),
      notify: (title, tag) => showNotification({ title, body: 'Reminder', tag }, () => {})
    })
    window.addEventListener('focus', checkForUpdate)
    window.addEventListener('focus', recheckLocked)
    window.addEventListener('focus', refreshAllInboxes)
    window.addEventListener('focus', syncNewMail)
    const seenFailures = new Set<string>()
    const stopFailureNotice = offlineStatus.subscribe((status) => {
      const notice = newFailureNotice(seenFailures, status)
      if (notice) showActionToast(notice, { label: 'Open Offline preferences', run: () => { settingsPage = 'offline'; showSettings = true } }, 10000)
    })
    connectOfflineStatus()
    window.addEventListener('focus', connectOfflineStatus)
    document.addEventListener('visibilitychange', onVisible)
    return () => { window.removeEventListener('keydown', handleKeydown); window.removeEventListener('online', handleOnline); window.removeEventListener('offline', handleOffline); window.removeEventListener(QUEUE_CHANGED, refreshQueueCount); stopRefresh(); stopRememberingAccount(); stopInboxes(); window.removeEventListener('focus', refreshAllInboxes); stopBodies(); bodyRequested.clear(); stopAccountWatch(); stopSpell(); stopNewMail(); newMail.apply(false); stopReminders(); stopCards(); stopFailureNotice(); window.removeEventListener('focus', checkForUpdate); window.removeEventListener('focus', recheckLocked); window.removeEventListener('focus', syncNewMail); window.removeEventListener('focus', connectOfflineStatus); disconnectOfflineStatus(); document.removeEventListener('visibilitychange', onVisible); stopDrawer(); stopComposeDrawer(); stopLayout() }
  })

  let reminderAccounts = ''
  function syncReminders(emails: string) {
    if (emails === reminderAccounts) return
    reminderAccounts = emails
    remindersChanged.update((n) => n + 1)
  }

  let prevRefreshKey = ''
  function syncRefresh() {
    const { refreshInterval: mode, activeAccountId: account } = getState()
    const locked = activeMailLocked() && !getState().unified
    const key = `${mode}|${account == null ? '' : listScope()}|${appMode}|${locked}`
    if (key === prevRefreshKey) return
    prevRefreshKey = key
    if (mode === 'off' || account == null || appMode !== 'mail' || locked) {
      stopRefresh()
      return
    }
    startRefresh(mode, refreshNow)
  }

  function setAppMode(mode: 'mail' | 'calendar' | 'contacts' | 'tasks') {
    appMode = mode
    syncRefresh()
  }
</script>

{#snippet showSidebar()}
  {#if collapsed}
    <button type="button" class="pane-btn" aria-label="Show sidebar" title="Show sidebar" aria-expanded={drawer} onclick={openSidebar}>
      <Icon name={narrow ? 'back' : 'sidebar'} />
    </button>
  {/if}
{/snippet}

{#snippet listStart()}
  {@render showSidebar()}
  {#if collapsed}
    <button type="button" class="pane-btn" aria-label="New Message" title="New Message" onclick={openCompose}>
      <Icon name="compose" />
    </button>
  {/if}
{/snippet}

<div class="app" data-layout={$layout} class:sidebar-open={drawer} class:queued={queuedCount > 0} style:--sidebar-w={sidebarWidth}>
        <Sidebar
        onFolderSelect={handleFolderSelect}
        onCompose={openCompose}
        onSettings={() => { void fromDrawer(() => { showSettings = true }) }}
        onShortcuts={() => { void fromDrawer(() => { showShortcuts = true }) }}
        onAbout={() => { void fromDrawer(() => { showAbout = true }) }}
        onClose={drawer ? closeSidebar : undefined}
        bind:menuOpen={primaryMenuOpen}
        onNewFolder={handleNewFolder}
        onNewSubFolder={handleNewSubFolder}
        onRenameFolder={handleRenameFolder}
        onDeleteFolder={handleDeleteFolder}
        onMoveMessages={(ids, folder) => moveMessagesTo(ids, folder)}
        folders={$store.folders}
        activeView={activeView}
      />
      {#if drawer}<div class="sidebar-scrim lp-backdrop" role="presentation" onclick={closeSidebar}></div>{/if}
      <div
        class="split-handle sidebar-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize folder column"
        use:splitter={sidebarSplit}
      ></div>
  
  <main class="main" inert={drawer}>
    {#if !mailShown}
      <HeaderBar controlsStart={collapsed && !drawer} controlsEnd label="Content header bar" class="main-headerbar">
        {#snippet start()}{@render showSidebar()}{/snippet}
        {#snippet title()}<PaneTitle title={mainTitle} status={offlineLine} />{/snippet}
      </HeaderBar>
    {/if}
    <HeaderBar>
      {#snippet strip()}
        <DamagedFilesNotice />
        <DeliveryNotices onReview={reviewDelivery} />
        {#if updateReady}
          <Banner testId="update-ready" title={restartProblem || 'Leoposta has been updated. Restart to use the new version.'} warning={!!restartProblem} actionLabel="Restart" onAction={restartIntoUpdate} secondaryLabel="Later" onSecondary={putOffUpdate} />
        {:else if $pwaUpdate}
          <Banner testId="update-ready" title="A new version of Leoposta is ready." actionLabel="Reload" onAction={() => { void $pwaUpdate?.() }} secondaryLabel="Later" onSecondary={() => pwaUpdate.set(null)} />
        {/if}
      {/snippet}
    </HeaderBar>
    {#if firstRun}
      <div class="first-run" data-testid="first-run">
        <StatusPage icon="inbox" title="Welcome to Leoposta" description="No mail account is set up yet. Add your IMAP/SMTP account to read and send mail; calendar and contacts use the optional CalDAV/CardDAV address of the same account.">
          <button class="first-run-btn" onclick={() => showSettings = true}>Set up an account</button>
          <GnupgConsent mode="setup" />
        </StatusPage>
      </div>
    {:else if appMode === 'calendar'}
      {#key $store.activeAccountId}<Calendar showToast={showToast} />{/key}
    {:else if appMode === 'contacts'}
      {#key $store.activeAccountId}<Contacts showToast={showToast} onOpenMail={openElsewhere} />{/key}
    {:else if appMode === 'tasks'}
      {#key $store.activeAccountId}<Tasks showToast={showToast} />{/key}
    {:else}
      <div class="content" class:has-selection={!!$store.selectedMessageId} style:--list-w={listWidth}>
        <MessageList
          onCompose={openCompose}
          onSelectMessage={(id, extend, toggle) => {
            if (toggle) { toggleSelection(id); loadSelectedBody() } else handleSelectMessage(id, !extend, !!extend)
          }}
          onAction={act}
          onBulkAction={(action, ids) => actMany(ids, action)}
          onMoveRequest={requestMove}
          onSearch={handleSearch}
          {ascending} onSort={toggleDateOrder}
          searchQuery={searchQuery}
          hasMore={$store.unified ? inboxMore : !searchQuery && $store.messages.filter(m => !m.outside).length < listTotal}
          {loadingMore}
          onLoadMore={loadMore}
          isLoading={$store.isLoading}
          error={$store.error}
          notice={$store.unified ? inboxNote : offlineNote}
          subtitle={mainSubtitle}
          statusLine={offlineLine}
          headerStart={listStart}
          controlsStart={collapsed && !drawer && !(narrow && !!$store.selectedMessageId)}
          controlsEnd={narrow && !$store.selectedMessageId}
        />
        <div
          class="split-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize list column"
          use:splitter={listSplit}
        ></div>
        {#if $store.selectedMessageId}
          <MessageView
            startControls={narrow && !drawer}
            onAction={(id, action) => actMany(selectionWith(id), action)}
            onMoveRequest={requestMove}
            onEditDraft={isDraftsFolder($store.activeFolder) ? (id) => openDraft(id, $store.activeFolder) : undefined}
            onReply={handleReplyKeyboard}
            onGone={messageGone}
            onSnoozed={messageSnoozed}
            onWoken={messageWoken}
            onProblem={(m) => showToast(m, 9000)}
            onSaved={(file) => showActionToast(`Saved “${file.name}” to ${folderLabel(file.folder)}`, { label: 'Open', run: () => { openDownload(file.id).catch((e: unknown) => showToast(e instanceof Error ? e.message : String(e), 9000)) } })}
          />
        {:else if !narrow}
          <div class="reading-empty">
            <HeaderBar controlsEnd label="Message header bar" class="reading-headerbar" />
            <StatusPage class="no-message" compact icon="unread" title="No Message Selected" />
          </div>
        {/if}
      </div>
    {/if}
    {#if $store.isComposing}
      <Compose
        onClose={() => { setComposing(false); clearCompose() }}
        onDraftSaved={handleDraftSaved}
        onSent={handleSent}
      />
    {/if}
  </main>

  {#if moveFor}
    <MovePicker
      folders={otherFolders ?? $store.folders}
      current={$store.activeFolder}
      onPick={(path) => { if (moveFor) actMany(moveFor, { moveTo: path }) }}
      onClose={() => { moveFor = null }}
    />
  {/if}

  {#if showPalette}
    <CommandPalette commands={paletteCommands} onClose={() => { showPalette = false }} />
  {/if}

  {#if showSettings}
    <Settings initialPage={settingsPage} onClose={() => { showSettings = false; settingsPage = 'accounts' }} />
  {/if}

  {#if showShortcuts}
    <ShortcutsDialog onClose={() => showShortcuts = false} />
  {/if}

  {#if $saveRequest}
    {#key $saveRequest}<SaveDialog request={$saveRequest} />{/key}
  {/if}
  {#if showAbout}
    <AboutDialog onClose={() => showAbout = false} />
  {/if}

  <Toast message={toast} action={toastAction} secondary={toastSecondary} progressMs={toastProgressMs} onDismiss={dismissToast} />
  <ReminderBanner />

  {#if showScheduled}
    <ScheduledMail onClose={() => showScheduled = false} />
  {/if}
  {#if showOutbox}
    <Outbox {online} onClose={() => showOutbox = false} />
  {/if}

  {#if queuedCount > 0}
    <button type="button" class="queue-badge" onclick={() => showOutbox = true}>
      {#if !online}{queuedCount} queued · will send when online{:else if draining}{queuedCount} sending…{:else}{queuedCount} unsent · Review{/if}
    </button>
  {/if}
</div>

<style>
  .app {
    display: flex;
    height: 100vh;
    overflow: hidden;
  }
  
  .main {
    flex: 1;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  
  .content {
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-direction: row;
  }

  .split-handle {
    width: 6px;
    min-width: 6px;
    cursor: col-resize;
    touch-action: none;
    background: var(--color-border);
    z-index: 10;
    transition: background 150ms ease;
  }
  .split-handle:hover,
  .split-handle:active {
    background: var(--color-accent);
    opacity: 0.55;
  }
  .split-handle:focus-visible {
    background: var(--color-accent);
    outline: 2px solid var(--color-accent);
    outline-offset: -1px;
  }

  .first-run {
    flex: 1;
    display: flex;
    overflow-y: auto;
  }
  .first-run-btn {
    padding: 10px 32px;
    border: none;
    border-radius: 9999px;
    background: var(--color-accent);
    color: var(--color-on-accent);
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  .first-run-btn:hover {
    background: var(--color-accent-hover);
  }

  .reading-empty {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    background: var(--color-bg);
  }

  .pane-btn {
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
  }
  .pane-btn:hover { background: var(--color-hover); }

  .app:not([data-layout="wide"]) .sidebar-handle { display: none; }
  .app:not([data-layout="wide"]) :global(.sidebar) { display: none; }
  .app.sidebar-open :global(.sidebar) {
    display: flex;
    position: fixed;
    top: 0;
    bottom: 0;
    left: 0;
    z-index: 150;
    width: min(280px, 85vw);
    box-shadow: var(--shadow-lg);
    animation: drawer-in var(--motion-dialog) var(--ease-out);
  }
  .app[data-layout="narrow"].sidebar-open :global(.sidebar) { width: 100%; }
  .app[data-layout="narrow"].queued { padding-bottom: 46px; }
  .sidebar-scrim {
    position: fixed;
    inset: 0;
    z-index: 140;
    background: rgb(0 0 6 / 0.25);
  }

  .app[data-layout="medium"] .content :global(.message-list-container) { min-width: 240px; max-width: 55%; }
  .app[data-layout="narrow"] .content > .split-handle { display: none; }
  .app[data-layout="narrow"] .content :global(.message-list-container) { width: 100%; min-width: 0; }
  .app[data-layout="narrow"] .content.has-selection :global(.message-list-container) { display: none; }

  .queue-badge {
    position: fixed;
    bottom: 12px;
    right: 16px;
    background: var(--color-accent);
    color: var(--color-on-accent);
    padding: 6px 14px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
    box-shadow: 0 4px 16px rgba(0,0,0,0.2);
    animation: badge-in var(--motion-toast) var(--ease-out);
    z-index: 200;
    border: none;
    cursor: pointer;
    font-family: inherit;
  }
</style>
