<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import { apiFetch, AccountAPI, GoaAPI, OfflineAPI, setActiveAccountEmail, type GoaAccount, type ServerSettings } from '../api'
  import {
    store, getState, setAccounts, setActiveAccount, setRefreshInterval
  } from '../store'
  import type { MailAccount } from '../store'
  import type { RefreshMode } from '../refresh'
  import { pgpUnlock, pgpLock, pgpStatus, pgpPublicKeys, pgpRemovePublicKey, gnupgState, setGnupg, type PgpStatus, type PgpPublicKey, type GnupgState } from '../lib/pgp'
  import PgpCreateKey from './PgpCreateKey.svelte'
  import PgpOwnKeys from './PgpOwnKeys.svelte'
  import PgpRestore from './PgpRestore.svelte'
  import SmimeSettings from './SmimeSettings.svelte'
  import Icon from './Icon.svelte'
  import { preferences, savePreferences, UNDO_SEND_CHOICES } from '../lib/preferences'
  import ConfirmDialog from './ConfirmDialog.svelte'
  import { plainDavOrigin } from '../lib/plainDav'
  import GnupgConsent from './GnupgConsent.svelte'
  import { accountSavePayload } from '../lib/accountForm'
  import { ACCOUNT_COLORS } from '../lib/accountColor'
  import { RULE_FIELDS, RULE_OPERATORS, RULE_ACTIONS, ruleProblem } from '../lib/rules'
  import { moveTargets } from '../lib/moveTargets'
  import { accountHeaders } from '../lib/accountHeader'
  import type { Rule } from '../lib/rules'
  import { DATE_LOCALES } from '../lib/dateFormat'
  import { tauriInvoke, pickFolder } from '../lib/shell'
  import { folderLabel } from '../lib/saveRequest'
  import { parseAliases, aliasText } from '../lib/sender'
  import CollectionDefaults from './CollectionDefaults.svelte'
  import NotificationSettings from './NotificationSettings.svelte'
  import ServerLookup from './ServerLookup.svelte'
  import SettingsTransfer from './SettingsTransfer.svelte'
  import type { FileAccount } from '../lib/settingsFile'
  import { withoutLookup, type Servers } from '../lib/lookedUpServers'
  import { spellAttrs } from '../lib/spell'
  import HealthPage from './HealthPage.svelte'
  import type { HealthCheck } from '../lib/health'
  import { offlineStatus, connectOfflineStatus, accountLines, storageLines, bytesLabel, CHANGE_LABEL, scopeOf, scopeHint, withFolder, isInbox, SCOPE_LABELS, type OfflineScopeKind } from '../lib/offlineStatus'

  let { onClose, initialPage = 'accounts' }: { onClose: () => void, initialPage?: 'accounts' | 'general' | 'privacy' | 'rules' | 'offline' } = $props()
  const accounts = $derived($store.accounts)

  let email = $state('')
  let accountName = $state('')
  let imapHost = $state('imap.example.com')
  let imapPort = $state('993')
  let imapTls = $state(true)
  let smtpHost = $state('smtp.example.com')
  let smtpPort = $state('465')
  let smtpTls = $state(true)
  let davUrl = $state('')
  let davUser = $state('')
  let davPass = $state('')
  let password = $state('')
  let login = $state({ email: '', name: '' })
  const loginShown = $derived(!!login.email && login.email === email.trim())

  let lookingUp = $state(false)
  let lookedUp: { domain: string, before: Servers, filled: Servers } | null = null

  const domainOf = (address: string) => address.trim().split('@')[1]?.toLowerCase() ?? ''
  const servers = (): Servers => ({ imapHost, imapPort, imapTls, smtpHost, smtpPort, smtpTls })

  function setServers(s: Servers) {
    imapHost = s.imapHost; imapPort = s.imapPort; imapTls = s.imapTls
    smtpHost = s.smtpHost; smtpPort = s.smtpPort; smtpTls = s.smtpTls
  }

  function useServers(s: ServerSettings) {
    const filled = { imapHost: s.imap.host, imapPort: String(s.imap.port), imapTls: s.imap.tls, smtpHost: s.smtp.host, smtpPort: String(s.smtp.port), smtpTls: s.smtp.tls }
    lookedUp = { domain: domainOf(email), before: lookedUp?.before ?? servers(), filled }
    setServers(filled)
    login = s.username === email.trim() ? { email: '', name: '' } : { email: email.trim(), name: s.username }
  }

  let fromFile = $state('')
  let smtpLogin = $state('')
  let transfers = $state(0)
  const fileShown = $derived(!!fromFile && fromFile === email.trim())
  const hostOf = (url: string) => { try { return new URL(url).hostname } catch { return '' } }
  const destinations = $derived([...new Set([imapHost, smtpHost, hostOf(davUrl)].filter(Boolean))])
  const foreignServers = $derived.by(() => {
    const domain = domainOf(email)
    return fromFile ? destinations.filter((h) => h !== domain && !h.endsWith(`.${domain}`)) : []
  })

  function imported(replacedRules: boolean) {
    if (replacedRules) {
      rulesLoaded = false
      rules = []
      rulesMsg = ''
      rulesRequest++
      fetchingRules = false
    }
    resetForm()
    transfers++
  }

  function setUpFromFile(a: FileAccount) {
    selectPage('accounts')
    resetForm()
    email = a.email; accountName = a.name
    setServers({ imapHost: a.imapHost, imapPort: String(a.imapPort), imapTls: a.imapTls, smtpHost: a.smtpHost, smtpPort: String(a.smtpPort), smtpTls: a.smtpTls })
    davUrl = a.davUrl; davUser = a.davUser
    if (a.imapUser && a.imapUser !== a.email) login = { email: a.email, name: a.imapUser }
    if (a.smtpUser && a.smtpUser !== (a.imapUser || a.email)) smtpLogin = a.smtpUser
    useSignature(a.signature ?? undefined)
    aliasLines = aliasText(a.aliases); catchAll = a.catchAll || ''; color = a.color || ''
    fromFile = a.email
  }

  function dropForeignServers(e: Event & { currentTarget: HTMLInputElement }) {
    if (editingId || !lookedUp || domainOf(e.currentTarget.value) === lookedUp.domain) return
    setServers(withoutLookup(servers(), lookedUp.filled, lookedUp.before))
    lookedUp = null
  }
  let isLoading = $state(false)
  let error = $state('')
  let editingId = $state<string | null>(null)
  let aliasLines = $state('')
  let catchAll = $state('')
  let color = $state('')
  let syncedPgpAccount: string | null | undefined

  function resetForm() {
    email = ''; accountName = ''
    imapHost = 'imap.example.com'; imapPort = '993'; imapTls = true
    smtpHost = 'smtp.example.com'; smtpPort = '465'; smtpTls = true
    davUrl = ''; davUser = ''; davPass = ''
    password = ''; editingId = null; error = ''
    login = { email: '', name: '' }
    lookedUp = null
    fromFile = ''
    smtpLogin = ''
    useSignature()
    aliasLines = ''; catchAll = ''; color = ''
    syncPgpAccount()
  }

  function startEdit(a: MailAccount) {
    editingId = a.id
    syncPgpAccount()
    lookedUp = null
    fromFile = ''
    smtpLogin = ''
    email = a.email
    accountName = a.name
    imapHost = a.imapHost; imapPort = String(a.imapPort); imapTls = a.imapTls
    smtpHost = a.smtpHost; smtpPort = String(a.smtpPort); smtpTls = a.smtpTls
    davUrl = a.davUrl || ''; davUser = a.davUser || ''; davPass = ''
    password = ''
    useSignature(a.signature)
    aliasLines = aliasText(a.aliases); catchAll = a.catchAll || ''; color = a.color || ''
    error = ''
  }

  function useSignature(s?: MailAccount['signature']) {
    sigEnabled = s?.enabled ?? false
    sigText = s?.text || ''
    sigPosition = s?.position === 'after_quote' ? 'after_quote' : 'standard'
  }

  let privacyError = $state('')
  let spellError = $state('')
  async function onSpellChange(patch: { spellcheck?: boolean, spellLang?: 'auto' | 'de' | 'en' }, e: Event) {
    const el = e.currentTarget as HTMLInputElement | HTMLSelectElement
    const before = $preferences
    spellError = ''
    try {
      await savePreferences(patch)
    } catch (err) {
      spellError = `Could not save: ${err instanceof Error ? err.message : String(err)}`
      if (el instanceof HTMLInputElement) el.checked = before.spellcheck
      else el.value = before.spellLang
    }
  }

  let grammarError = $state('')
  async function onGrammarChange(patch: { grammarCheck?: boolean, grammarPort?: number }, e: Event) {
    const el = e.currentTarget as HTMLInputElement
    const before = $preferences
    grammarError = ''
    try {
      await savePreferences(patch)
    } catch (err) {
      grammarError = `Could not save: ${err instanceof Error ? err.message : String(err)}`
      if (el.type === 'checkbox') el.checked = before.grammarCheck
      else el.value = String(before.grammarPort)
    }
  }

  async function onPrivacyChange(name: 'trackingProtection' | 'linkProtection' | 'authWarnings' | 'safeView' | 'keyLookup', e: Event) {
    const box = e.currentTarget as HTMLInputElement
    const on = box.checked
    privacyError = ''
    try {
      await savePreferences({ [name]: on })
    } catch (err) {
      privacyError = `Could not save: ${err instanceof Error ? err.message : String(err)}`
      box.checked = !on
    }
  }

  const desktopShell = tauriInvoke(window) !== null
  let downloadError = $state('')
  let pickingDownloadDir = $state(false)
  async function onDownloadAskChange(e: Event) {
    const box = e.currentTarget as HTMLInputElement
    const on = box.checked
    downloadError = ''
    try {
      await savePreferences({ downloadAsk: on })
    } catch (err) {
      downloadError = `Could not save: ${err instanceof Error ? err.message : String(err)}`
      box.checked = !on
    }
  }
  async function setDownloadDir(next: () => Promise<string | null>) {
    if (pickingDownloadDir) return
    pickingDownloadDir = true
    downloadError = ''
    try {
      const dir = await next()
      if (dir !== null) await savePreferences({ downloadDir: dir })
    } catch (err) {
      downloadError = `Could not change the folder: ${err instanceof Error ? err.message : String(err)}`
    } finally {
      pickingDownloadDir = false
    }
  }

  let dateError = $state('')
  async function onDateLocaleChange(e: Event) {
    const select = e.currentTarget as HTMLSelectElement
    const before = $preferences.dateLocale
    dateError = ''
    try {
      await savePreferences({ dateLocale: select.value })
    } catch (err) {
      dateError = `Could not save: ${err instanceof Error ? err.message : String(err)}`
      select.value = before
    }
  }

  let conversationError = $state('')
  async function onConversationChange(e: Event) {
    const box = e.currentTarget as HTMLInputElement
    const on = box.checked
    conversationError = ''
    try {
      await savePreferences({ conversationView: on })
    } catch (err) {
      conversationError = `Could not save: ${err instanceof Error ? err.message : String(err)}`
      box.checked = !on
    }
  }

  let undoSendError = $state('')
  async function onUndoSendChange(e: Event) {
    const select = e.currentTarget as HTMLSelectElement
    const before = $preferences.undoSendSeconds
    undoSendError = ''
    try {
      await savePreferences({ undoSendSeconds: Number(select.value) })
    } catch (err) {
      undoSendError = `Could not save: ${err instanceof Error ? err.message : String(err)}`
      select.value = String(before)
    }
  }

  function onRefreshIntervalChange(e: Event) {
    const el = e.currentTarget as HTMLSelectElement
    setRefreshInterval(el.value as RefreshMode)
  }

  let sigEnabled = $state(false)
  let sigText = $state('')
  let sigPosition = $state<'standard' | 'after_quote'>('standard')
  
  let pgpPrivate = $state('')
  let pgpPublic = $state('')
  let pgpPassphrase = $state('')
  let pgpLoading = $state(false)
  let pgpMsg = $state('')
  let pgpErr = $state('')

  const PAGES = [
    { id: 'general', label: 'General', icon: 'general' },
    { id: 'accounts', label: 'Accounts', icon: 'accounts' },
    { id: 'privacy', label: 'Privacy & Safety', icon: 'secure' },
    { id: 'offline', label: 'Offline', icon: 'offline' },
    { id: 'rules', label: 'Rules', icon: 'rules' },
    { id: 'health', label: 'Account Health', icon: 'warning' },
  ] as const
  let page = $state<'accounts' | 'general' | 'privacy' | 'rules' | 'offline' | 'health'>(untrack(() => initialPage))

  connectOfflineStatus()

  let healthChecks = $state<Record<string, HealthCheck | undefined>>({})
  let offlineBusy = $state('')
  let offlineError = $state('')
  async function syncNow(email: string) {
    offlineBusy = email; offlineError = ''
    try { await OfflineAPI.sync(email) } catch (e) { offlineError = e instanceof Error ? e.message : String(e) } finally { offlineBusy = '' }
  }
  async function setPaused(email: string, paused: boolean) {
    offlineBusy = email; offlineError = ''
    try { await OfflineAPI.pause(email, paused) } catch (e) { offlineError = e instanceof Error ? e.message : String(e) } finally { offlineBusy = '' }
  }
  async function saveScope(email: string, scope: OfflineScopeKind, skip: string[], revert: () => void) {
    offlineBusy = email; offlineError = ''
    try { await OfflineAPI.setScope(email, scope, skip) } catch (e) { offlineError = e instanceof Error ? e.message : String(e); revert() } finally { offlineBusy = '' }
  }
  async function dismissFailed(email: string) {
    offlineBusy = email; offlineError = ''
    try { await OfflineAPI.dismissFailed(email) } catch (e) { offlineError = e instanceof Error ? e.message : String(e) } finally { offlineBusy = '' }
  }

  let rules: Rule[] = $state([])
  let rulesMsg = $state('')
  let rulesErr = $state('')
  let rulesLoading = $state(false)
  let rulesLoaded = $state(false)

  let fetchingRules = false
  let rulesRequest = 0

  async function loadRules() {
    if (rulesLoaded || fetchingRules) return
    fetchingRules = true
    const request = ++rulesRequest
    rulesErr = ''
    try {
      const r = await apiFetch('/api/rules')
      const d = await r.json().catch(() => ({}))
      if (request !== rulesRequest) return
      if (!r.ok || d.error || !Array.isArray(d.rules)) throw new Error(d.error || `the server answered ${r.status}`)
      rules = d.rules
      rulesLoaded = true
    } catch (e) {
      if (request === rulesRequest) rulesErr = `The rules could not be loaded: ${e instanceof Error ? e.message : String(e)}`
    } finally {
      if (request === rulesRequest) fetchingRules = false
    }
  }

  function addRule() {
    rules = [...rules, { enabled: true, conditions: [{ field: 'from', operator: 'contains', value: '' }], action: { type: 'flag' } }]
  }

  function removeRule(index: number) {
    rules = rules.filter((_, i) => i !== index)
  }

  async function saveRules() {
    rulesMsg = ''
    rulesErr = ''
    const problem = rules.map((r, i) => ruleProblem(r, i)).find(Boolean)
    if (problem) { rulesErr = problem; return }
    rulesLoading = true
    try {
      const r = await apiFetch('/api/rules', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rules })
      })
      const d = await r.json()
      if (d.success) rulesMsg = `Saved ${rules.length} rule${rules.length === 1 ? '' : 's'}`
      else rulesErr = d.error || 'Failed to save rules'
    } catch (e) {
      rulesErr = e instanceof Error ? e.message : String(e)
    }
    rulesLoading = false
  }

  function selectPage(id: typeof page) {
    page = id
    if (id === 'rules') loadRules().catch(() => {})
    if (id === 'accounts') loadGoaAccounts().catch(() => {})
  }

  async function loadAccounts() {
    try {
      const saved = await AccountAPI.list()
      const list = Array.isArray(saved) ? saved : []
      setAccounts(list)
    } catch { }
  }

  let goaAvailable = $state(false)
  let goaAccounts = $state<GoaAccount[]>([])
  let goaImporting = $state<string | null>(null)
  let goaError = $state('')
  let goaMsg = $state('')

  async function loadGoaAccounts() {
    try {
      const { available, accounts: list } = await GoaAPI.accounts()
      goaAvailable = available
      goaAccounts = Array.isArray(list) ? list : []
    } catch { goaAvailable = false; goaAccounts = [] }
  }

  async function handleGoaImport(goaId: string) {
    goaImporting = goaId; goaError = ''; goaMsg = ''
    try {
      const active = $store.accounts.find(a => a.id === $store.activeAccountId)
      const r = await GoaAPI.import(goaId, { targetEmail: active?.email })
      const saved = await AccountAPI.list()
      setAccounts(Array.isArray(saved) ? saved : [])
      goaMsg = `Imported into ${r.email || 'your account'}`
    } catch (e) {
      goaError = e instanceof Error ? e.message : String(e)
    }
    goaImporting = null
  }

  let pgpState = $state<PgpStatus | null>(null)
  let pgpUnlockPass = $state('')
  let pgpPublics = $state<PgpPublicKey[]>([])
  let pgpPicked = $state<string | null>(null)
  const editingAccountEmail = $derived(editingId ? ($store.accounts.find(a => a.id === editingId)?.email || '') : '')

  const pgpAccount = $derived.by(() => {
    const list = $store.accounts
    if (pgpPicked && list.some(a => a.email === pgpPicked)) return pgpPicked
    const editing = editingId ? list.find(a => a.id === editingId) : null
    if (editing) return editing.email
    return (list.find(a => a.id === $store.activeAccountId) || list[0])?.email || null
  })

  async function refreshPgpState() {
    const account = pgpAccount
    try {
      const st = await pgpStatus(account)
      if (account === pgpAccount) pgpState = st
    } catch { }
    try { pgpPublics = await pgpPublicKeys() } catch { }
  }

  async function handlePgpUnlock() {
    pgpErr = ''; pgpMsg = ''; pgpLoading = true
    try {
      await pgpUnlock(pgpUnlockPass, pgpAccount)
      pgpUnlockPass = ''
      pgpMsg = 'Key unlocked (until you lock it, the server restarts, or 15 minutes pass unused)'
    } catch (e) { pgpErr = e instanceof Error ? e.message : String(e) }
    pgpLoading = false
    await refreshPgpState()
  }

  async function handlePgpLock() {
    pgpErr = ''; pgpMsg = ''
    try { await pgpLock(pgpAccount); pgpMsg = 'Key locked' } catch (e) { pgpErr = e instanceof Error ? e.message : String(e) }
    await refreshPgpState()
  }

  async function handlePgpSave() {
    if (!pgpPrivate && !pgpPublic) { pgpErr = 'Paste a private key (or at least a public key)'; return }
    if (pgpPrivate && !pgpAccount) { pgpErr = 'Add an account first: the private key belongs to an account'; return }
    pgpLoading = true; pgpErr = ''; pgpMsg = ''
    try {
      const r = await apiFetch('/api/pgp', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...accountHeaders(pgpAccount) },
        body: JSON.stringify({ privateAsc: pgpPrivate, publicAsc: pgpPublic, passphrase: pgpPassphrase })
      })
      const d = await r.json().catch(() => ({}))
      if (r.ok && d.success) {
        if (!pgpPrivate) pgpMsg = 'Public key added'
        else if ((d.state?.keys?.length || 1) > 1) pgpMsg = `PGP key saved: this account now has ${d.state.keys.length} private keys` + (d.state.keys.some((k: { hasPassphrase: boolean, unlocked: boolean }) => k.hasPassphrase && !k.unlocked) ? ' (some are locked: unlock them to read their mail)' : '')
        else pgpMsg = d.state?.unlocked ? 'PGP key saved and unlocked' : (d.state?.hasPassphrase ? 'PGP key saved (locked: unlock it to read encrypted mail)' : 'PGP key saved')
        pgpPrivate = ''; pgpPublic = ''; pgpPassphrase = ''
      }
      else pgpErr = d.error || `Saving the key failed (${r.status})`
    } catch (e) { pgpErr = e instanceof Error ? e.message : String(e) }
    pgpLoading = false
    await refreshPgpState()
  }

  async function handlePgpDelete() {
    if (!confirm(`Remove ${(pgpState?.keys?.length || 1) > 1 ? 'all PGP private keys' : 'the PGP private key'} of ${pgpAccount}?`)) return
    pgpErr = ''; pgpMsg = ''
    try {
      const r = await apiFetch('/api/pgp', { method: 'DELETE', headers: accountHeaders(pgpAccount) })
      if (!r.ok) throw new Error(`Removing the key failed (${r.status})`)
      pgpPrivate = ''; pgpPublic = ''; pgpPassphrase = ''; pgpMsg = 'PGP private key removed'
    } catch (e) { pgpErr = e instanceof Error ? e.message : String(e) }
    await refreshPgpState()
  }

  async function handlePublicRemove(k: PgpPublicKey) {
    if (!confirm(`Remove the public key of ${k.userIds.map(u => u.email || u.name).join(', ') || k.fingerprint}?`)) return
    pgpErr = ''; pgpMsg = ''
    try { await pgpRemovePublicKey(k.fingerprint); pgpMsg = 'Public key removed' } catch (e) { pgpErr = e instanceof Error ? e.message : String(e) }
    await refreshPgpState()
  }

  function syncPgpAccount() {
    if (pgpAccount === syncedPgpAccount) return
    syncedPgpAccount = pgpAccount
    void refreshPgpState()
  }

  let gnupg = $state<GnupgState | null>(null)
  async function refreshGnupg() {
    try { gnupg = await gnupgState() } catch { gnupg = null }
  }
  async function toggleGnupg(box: HTMLInputElement) {
    const enabled = box.checked
    pgpErr = ''; pgpMsg = ''
    try { await setGnupg(enabled); pgpMsg = enabled ? 'GnuPG keys are used for mail Leoposta cannot open' : 'GnuPG keys are not used'; await refreshGnupg() } catch (e) { pgpErr = e instanceof Error ? e.message : String(e); box.checked = !enabled }
  }
  const opener = document.activeElement as HTMLElement | null
  onMount(() => () => { if (opener?.isConnected && opener !== document.body) opener.focus() })

  onMount(() => {
    loadAccounts().catch(() => {})
    loadGoaAccounts().catch(() => {})
    void refreshGnupg()
    if (page === 'rules') void loadRules()
    return store.subscribe(syncPgpAccount)
  })

  const plainDav = $derived(plainDavOrigin(davUrl))
  let askPlainDav = $state(false)

  function handleSave() {
    if (!email) { error = 'Email is required'; return }
    if (!editingId && !password) { error = 'Password is required for a new account'; return }
    if (plainDav && accounts.find(a => a.id === editingId)?.davPlainOk !== plainDav) { askPlainDav = true; return }
    save()
  }

  function save() {

    isLoading = true
    error = ''

    const payload = accountSavePayload({
      editing: !!editingId, name: accountName, email, loginName: loginShown ? login.name : '', smtpLoginName: fileShown ? smtpLogin : '',
      imapHost, imapPort, imapTls, smtpHost, smtpPort, smtpTls,
      davUrl, davUser, davPass, davPlainOk: plainDav, password,
      signature: { enabled: sigEnabled, text: sigText, position: sigPosition },
      aliases: parseAliases(aliasLines), catchAll, color
    })

    healthChecks = {}
    const op = editingId ? AccountAPI.update(email, payload) : AccountAPI.add(payload)

    op
      .then(async () => {
        const saved = await AccountAPI.list()
        setAccounts(Array.isArray(saved) ? saved : [])
        if (!editingId) {
          const added = $store.accounts.find(a => a.email.toLowerCase() === email.toLowerCase())
          if (added) setActiveAccount(added.id)
        }
        resetForm()
        onClose()
      })
      .catch(err => { error = err.message })
      .finally(() => { isLoading = false })
  }

  function handleAdd() {
    resetForm()
  }

  function handleRemove(id: string) {
    const acc = getState().accounts.find(a => a.id === id)
    if (!acc || !confirm(`Remove ${acc.email}?`)) return
    AccountAPI.remove(acc.email)
      .then(async () => {
        if (editingId === id) resetForm()
        const saved = await AccountAPI.list()
        setAccounts(Array.isArray(saved) ? saved : [])
        if (getState().activeAccountId === id) {
          const next = $store.accounts[0]
          if (next) setActiveAccount(next.id)
          else setActiveAccountEmail(null)
        }
      })
      .catch(err => { error = err.message })
  }
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onClose() } }} />

<div class="settings-overlay lp-backdrop" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) onClose() }}>
  <div class="settings-modal lp-dialog" role="dialog" aria-modal="true" aria-label="Preferences" tabindex="-1">
    <div class="settings-nav" role="tablist" aria-orientation="vertical" aria-label="Preferences pages">
      {#each PAGES as item (item.id)}
        <button type="button" role="tab" id={`prefs-tab-${item.id}`} aria-selected={page === item.id} aria-controls="prefs-page" class={page === item.id ? 'nav-item active' : 'nav-item'} onclick={() => selectPage(item.id)}>
          <Icon name={item.icon} />
          <span>{item.label}</span>
        </button>
      {/each}
    </div>
    <div class="settings-main">
    <div class="modal-header">
      <h2 class="settings-title">{PAGES.find((x) => x.id === page)?.label}</h2>
      <button type="button" class="close-btn" aria-label="Close preferences" title="Close" onclick={onClose}><Icon name="close" /></button>
    </div>
    
    {#key page}
    <div class="modal-body" id="prefs-page" role="tabpanel" aria-labelledby={`prefs-tab-${page}`}>
      {#if page === 'rules'}
        <p class="hint rules-intro">Rules run on the server for new mail arriving in the Inbox. The first matching rule wins.</p>
        {#if rulesMsg}<div class="error-banner ok-banner" role="status">{rulesMsg}</div>{/if}
        {#if rulesErr}<div class="error-banner">{rulesErr}</div>{/if}

        {#each rules as rule, i (i)}
          <div class="rule-card">
            <div class="rule-row">
              <label class="rule-toggle">
                <input type="checkbox" bind:checked={rule.enabled} />
                <span>Enabled</span>
              </label>
              <button class="btn-secondary btn-tiny" onclick={() => removeRule(i)}>Remove</button>
            </div>
            {#each rule.conditions as cond, ci (ci)}
              <div class="rule-cond">
                <select bind:value={cond.field} aria-label="Condition field">
                  {#each RULE_FIELDS as f (f.value)}<option value={f.value}>{f.label}</option>{/each}
                </select>
                <select bind:value={cond.operator} aria-label="Condition operator">
                  {#each RULE_OPERATORS as o (o.value)}<option value={o.value}>{o.label}</option>{/each}
                </select>
                <input type="text" bind:value={cond.value} placeholder="value" aria-label="Condition value" />
                <button class="btn-tiny" onclick={() => rule.conditions = rule.conditions.filter((_, j) => j !== ci)} title="Remove condition" aria-label="Remove condition"><Icon name="close" /></button>
              </div>
            {/each}
            <button class="btn-secondary btn-tiny rule-add-cond" onclick={() => rule.conditions = [...rule.conditions, { field: 'subject', operator: 'contains', value: '' }]}>+ Add condition</button>
            <div class="rule-action">
              <span class="rule-arrow">→</span>
              <select value={rule.action.type} onchange={(e) => rule.action = { type: (e.currentTarget as HTMLSelectElement).value as Rule['action']['type'] }} aria-label="Rule action">
                {#each RULE_ACTIONS as a (a.value)}<option value={a.value}>{a.label}</option>{/each}
              </select>
              {#if rule.action.type === 'move'}
                <select bind:value={rule.action.value} aria-label="Move to folder">
                  <option value={undefined} disabled>Choose a folder…</option>
                  {#if rule.action.value && !moveTargets($store.folders, '').some(t => t.path === rule.action.value)}
                    <option value={rule.action.value}>{rule.action.value}</option>
                  {/if}
                  {#each moveTargets($store.folders, 'INBOX') as t (t.path)}
                    <option value={t.path}>{'\u00a0\u00a0'.repeat(t.depth)}{t.label}</option>
                  {/each}
                </select>
              {:else if rule.action.type === 'label'}
                <input type="text" bind:value={rule.action.value} placeholder="label (one word)" aria-label="Label" />
              {/if}
            </div>
          </div>
        {/each}

        {#if rulesLoaded && !rules.length}
          <div class="rules-empty"><strong>No rules yet</strong>A rule files, flags or labels new mail for you, for example everything from one sender into a folder.</div>
        {/if}
        <div class="pgp-actions">
          <button class="btn-primary" onclick={addRule} disabled={!rulesLoaded}>+ Add rule</button>
          <button class="btn-secondary" onclick={saveRules} disabled={rulesLoading || !rulesLoaded}>
            {#if rulesLoading}Saving...{:else}Save rules{/if}
          </button>
        </div>
       {:else if page === 'general'}
       <div class="form-section">
         <h3>Date &amp; Time</h3>
         <div class="form-group">
           <label for="set-date-locale">Format</label>
           <select id="set-date-locale" value={$preferences.dateLocale} onchange={onDateLocaleChange}>
             {#each DATE_LOCALES as l (l.tag)}<option value={l.tag}>{l.label}</option>{/each}
           </select>
           <p class="hint">How dates and times are written in the message list, the reading pane and elsewhere. Automatic follows this computer's regional settings.</p>
           {#if dateError}<p class="pgp-err" role="alert">{dateError}</p>{/if}
         </div>
       </div>

       <div class="form-section">
         <h3>Reading</h3>
         <div class="form-group checkbox">
           <label>
             <input type="checkbox" checked={$preferences.conversationView} onchange={onConversationChange} />
             Conversation view
           </label>
           <p class="hint">Show the whole conversation around the opened message, including your replies. Needs the mail server.</p>
           {#if conversationError}<p class="pgp-err" role="alert">{conversationError}</p>{/if}
         </div>
       </div>

       <div class="form-section">
         <h3>Writing</h3>
         <div class="form-group checkbox">
           <label>
             <input type="checkbox" checked={$preferences.spellcheck} onchange={(e) => onSpellChange({ spellcheck: (e.currentTarget as HTMLInputElement).checked }, e)} />
             Check spelling while writing
           </label>
         </div>
         <div class="form-group">
           <label for="set-spell-lang">Language</label>
           <select id="set-spell-lang" value={$preferences.spellLang} disabled={!$preferences.spellcheck} onchange={(e) => onSpellChange({ spellLang: (e.currentTarget as HTMLSelectElement).value as 'auto' | 'de' | 'en' }, e)}>
             <option value="auto">Automatic (system language)</option>
             <option value="de">Deutsch</option>
             <option value="en">English</option>
           </select>
           <p class="hint">Applies to the subject, the message and the signature. The dictionaries come from your system.</p>
         </div>
         {#if spellError}<p class="pgp-err" role="alert">{spellError}</p>{/if}
         <div class="form-group checkbox">
           <label>
             <input type="checkbox" checked={$preferences.grammarCheck} onchange={(e) => onGrammarChange({ grammarCheck: (e.currentTarget as HTMLInputElement).checked }, e)} />
             Check grammar with LanguageTool
           </label>
         </div>
         <div class="form-group">
           <label for="set-grammar-port">LanguageTool port</label>
           <input id="set-grammar-port" type="number" min="1024" max="65535" step="1" value={$preferences.grammarPort} disabled={!$preferences.grammarCheck} onchange={(e) => onGrammarChange({ grammarPort: Number((e.currentTarget as HTMLInputElement).value) }, e)} />
           <p class="hint">Off by default. Needs a LanguageTool server that runs on this computer. The text of the message you write is sent to 127.0.0.1 on this port and nowhere else. Hints appear under the message and never stop you from sending.</p>
         </div>
         {#if grammarError}<p class="pgp-err" role="alert">{grammarError}</p>{/if}
       </div>

       <div class="form-section">
         <h3>Sending</h3>
         <div class="form-group">
           <label for="set-undo-send">Undo Send</label>
           <select id="set-undo-send" value={String($preferences.undoSendSeconds)} onchange={onUndoSendChange}>
             {#each UNDO_SEND_CHOICES as seconds (seconds)}
               <option value={String(seconds)}>{seconds === 0 ? 'Off' : `${seconds} seconds`}</option>
             {/each}
           </select>
           <p class="hint">
             How long a sent message waits so you can take it back. Signed or
             encrypted and scheduled mail is sent without waiting.
           </p>
           {#if undoSendError}<p class="pgp-err" role="alert">{undoSendError}</p>{/if}
         </div>
       </div>

       <div class="form-section">
         <h3>Inbox sync</h3>
         <div class="form-group">
           <label for="set-inbox-auto-refresh">Inbox auto-refresh</label>
           <select id="set-inbox-auto-refresh" value={$store.refreshInterval}
                   onchange={onRefreshIntervalChange}>
             <option value="instant">Instant (push)</option>
             <option value="5m">Every 5 minutes</option>
             <option value="15m">Every 15 minutes</option>
             <option value="60m">Every 60 minutes</option>
             <option value="off">Off</option>
           </select>
           <p class="hint">
             The list and unread badge refresh when new mail arrives — or on a
             fixed cadence. Never refreshes while you are typing.
           </p>
         </div>
       </div>

       {#key transfers}<NotificationSettings />{/key}
       <SettingsTransfer onSetUp={setUpFromFile} onImported={imported} />

       {#if desktopShell}
         <div class="form-section">
           <h3>Downloads</h3>
           <div class="form-group checkbox">
             <label>
               <input type="checkbox" checked={$preferences.downloadAsk} onchange={onDownloadAskChange} />
               Ask where to save each attachment
             </label>
           </div>
           <div class="form-group">
             <span class="download-dir-label">Save to</span>
             <div class="download-dir">
               <span class="download-dir-name" data-testid="download-dir" title={$preferences.downloadDir || 'Downloads'}>{folderLabel($preferences.downloadDir)}</span>
               <button type="button" class="btn-secondary" disabled={pickingDownloadDir} onclick={() => setDownloadDir(() => pickFolder($preferences.downloadDir))}>Choose Folder…</button>
               {#if $preferences.downloadDir}<button type="button" class="btn-secondary" disabled={pickingDownloadDir} onclick={() => setDownloadDir(async () => '')}>Use Downloads</button>{/if}
             </div>
           </div>
           {#if downloadError}<p class="pgp-err" role="alert">{downloadError}</p>{/if}
         </div>
       {/if}

       {:else if page === 'health'}
        <HealthPage bind:checks={healthChecks} {accounts} onEdit={(a) => { selectPage('accounts'); startEdit(a) }} onShowChanges={() => selectPage('offline')} />

       {:else if page === 'offline'}
        {#if !$offlineStatus || !$offlineStatus.accounts.length}
          <div class="form-section"><p class="hint">No account is set up, so there is nothing to copy.</p></div>
        {/if}
        {#each $offlineStatus?.accounts ?? [] as acct, ai (acct.email)}
          {@const lines = accountLines(acct)}
          {@const scope = scopeOf(acct)}
          {@const storage = storageLines(acct)}
          <div class="form-section" data-testid="offline-account">
            <h3>{acct.email}</h3>
            <p class="offline-line"><span class="offline-what">Mail</span><span data-testid="offline-mail">{lines.mail}</span></p>
            <p class="offline-line"><span class="offline-what">Calendars and contacts</span><span data-testid="offline-dav">{lines.dav}</span></p>
            {#each lines.problems as problem (problem)}<p class="hint">{problem}</p>{/each}
            <p class="offline-line"><span class="offline-what">Disk space used</span><span data-testid="offline-used">{storage.used}</span></p>
            {#if storage.estimate}<p class="hint" data-testid="offline-estimate">{storage.estimate}</p>{/if}
            {#if storage.tooLarge}<p class="hint" data-testid="offline-toolarge">{storage.tooLarge}</p>{/if}
            {#if acct.usage.folders.length}
              <details class="offline-folders" data-testid="offline-folders">
                <summary>By folder</summary>
                <ul>
                  {#each acct.usage.folders as f (f.path)}
                    <li>{f.path}: {f.bodies.toLocaleString('en-US')} of {f.messages.toLocaleString('en-US')} messages, {bytesLabel(f.bytes)}</li>
                  {/each}
                </ul>
              </details>
            {/if}
            <div class="form-group" data-testid="offline-scope">
              <label for="offline-scope-{ai}">Copy to this computer</label>
              <select id="offline-scope-{ai}" value={scope.scope} disabled={offlineBusy === acct.email} onchange={(e) => { const el = e.currentTarget as HTMLSelectElement; saveScope(acct.email, el.value as OfflineScopeKind, scope.skip, () => { el.value = scope.scope }) }}>
                {#each Object.entries(SCOPE_LABELS) as [value, label] (value)}<option {value}>{label}</option>{/each}
              </select>
            </div>
            {#if acct.available?.length}
              <details class="offline-folders" data-testid="offline-folder-choice">
                <summary>Folders to copy ({acct.available.length - scope.skip.filter((p) => acct.available?.includes(p)).length} of {acct.available.length})</summary>
                {#each acct.available as folder, fi (folder)}
                  <div class="form-group checkbox">
                    <label for="offline-folder-{ai}-{fi}">
                      <input id="offline-folder-{ai}-{fi}" type="checkbox" checked={isInbox(folder) || !scope.skip.includes(folder)} disabled={isInbox(folder) || offlineBusy === acct.email}
                        onchange={(e) => { const box = e.currentTarget as HTMLInputElement; const on = box.checked; saveScope(acct.email, scope.scope, withFolder(scope.skip, folder, on), () => { box.checked = !on }) }} />
                      {folder}
                    </label>
                  </div>
                {/each}
              </details>
            {/if}
            {#if scopeHint(scope)}<p class="hint" data-testid="offline-scope-hint">{scopeHint(scope)}</p>{/if}
            {#if acct.changes.pending > 0}
              <p class="offline-line"><span class="offline-what">Waiting for the server</span><span data-testid="offline-pending">{acct.changes.pending} {acct.changes.pending === 1 ? 'change' : 'changes'}</span></p>
            {/if}
            {#if acct.changes.failed > 0}
              <div class="offline-failed" data-testid="offline-failed">
                <p class="offline-what">Changes to review</p>
                <ul>
                  {#each acct.changes.failedList as change, i (i)}
                    <li><strong>{CHANGE_LABEL[change.kind] ?? change.kind}</strong> in {change.folder}: {change.error}</li>
                  {/each}
                </ul>
                <button class="btn-secondary btn-tiny" disabled={offlineBusy === acct.email} onclick={() => dismissFailed(acct.email)}>Dismiss</button>
              </div>
            {/if}
            <div class="offline-actions">
              <button class="btn-secondary" disabled={offlineBusy === acct.email || acct.state === 'syncing' || acct.paused === 'user'} onclick={() => syncNow(acct.email)}>Sync now</button>
              <button class="btn-secondary" disabled={offlineBusy === acct.email} onclick={() => setPaused(acct.email, acct.paused !== 'user')}>{acct.paused === 'user' ? 'Resume' : 'Pause'}</button>
            </div>
          </div>
        {/each}
        {#if offlineError}<div class="error-banner" role="alert">{offlineError}</div>{/if}
        <div class="form-section">
          <h3>Where it is kept</h3>
          <p class="hint">The copy lives on this computer, in the data folder of Leoposta. Leoposta does not encrypt it: use full-disk encryption to protect it.</p>
        </div>
       {:else if page === 'privacy'}
       <div class="form-section">
         <h3>Reading mail</h3>
         <div class="form-group checkbox">
           <label>
             <input type="checkbox" checked={$preferences.safeView} onchange={(e) => onPrivacyChange('safeView', e)} />
             Simplified view
           </label>
           <p class="hint">Show HTML mail in the app's own fonts and colours, without the sender's layout or hidden text. "Show Original Formatting" brings the original back for one message.</p>
         </div>
         <div class="form-group checkbox">
           <label>
             <input type="checkbox" checked={$preferences.trackingProtection} onchange={(e) => onPrivacyChange('trackingProtection', e)} />
             Tracking protection
           </label>
           <p class="hint">Block tracking pixels even after "Load images" and remove tracking parameters from links.</p>
         </div>
         <div class="form-group checkbox">
           <label>
             <input type="checkbox" checked={$preferences.linkProtection} onchange={(e) => onPrivacyChange('linkProtection', e)} />
             Link protection
           </label>
           <p class="hint">Show where a link really goes before it opens, with warnings for look-alike or hidden addresses.</p>
         </div>
         <div class="form-group checkbox">
           <label>
             <input type="checkbox" checked={$preferences.authWarnings} onchange={(e) => onPrivacyChange('authWarnings', e)} />
             Authentication warnings
           </label>
           <p class="hint">Mark senders your mail server verified (SPF, DKIM, DMARC) and warn when the check failed or the name shows another address.</p>
         </div>
         <div class="form-group checkbox">
           <label>
             <input type="checkbox" checked={$preferences.keyLookup} onchange={(e) => onPrivacyChange('keyLookup', e)} />
             Search for OpenPGP keys online
           </label>
           <p class="hint">Adds "Search online" in Compose when a recipient's key is missing. The mail domain of that address and keys.openpgp.org then learn whom you want to write to.</p>
         </div>
         {#if privacyError}<p class="pgp-err" role="alert">{privacyError}</p>{/if}
       </div>

       {:else if page === 'accounts'}
       {#if accounts.length}
         <div class="form-section acct-list-sec">
           <h3>Your accounts</h3>
           <div class="acct-list">
             {#each accounts as a (a.id)}
               <div class="acct-row" class:active={a.id === $store.activeAccountId}>
                 <div class="acct-info">
                   <div class="acct-name">{a.name || a.email}{#if a.id === $store.activeAccountId}<span class="acct-badge">Active</span>{/if}</div>
                   <div class="acct-email">{a.email}</div>
                 </div>
                 <div class="acct-actions">
                   {#if a.id !== $store.activeAccountId}<button class="btn-tiny" onclick={() => setActiveAccount(a.id)} aria-label={`Use ${a.email}`}>Use</button>{/if}
                   <button class="btn-tiny" onclick={() => startEdit(a)} aria-label={`Edit ${a.email}`}>Edit</button>
                   <button class="btn-tiny btn-tiny-danger" onclick={() => handleRemove(a.id)} aria-label={`Remove ${a.email}`}>Remove</button>
                 </div>
               </div>
             {/each}
           </div>
            {#if editingId}
             <div class="acct-actions-row">
               <button class="btn-secondary btn-tiny" onclick={resetForm}>+ New account</button>
             </div>
           {/if}
         </div>
       {:else}
         <p class="hint">No accounts configured yet. Add one below.</p>
       {/if}

       {#if goaAvailable && goaAccounts.length && !editingId}
         <div class="form-section acct-list-sec goa-import-sec">
           <h3>Import from GNOME Online Accounts</h3>
           <div class="acct-list">
             {#each goaAccounts as g (g.goaId)}
               <div class="acct-row">
                 <div class="acct-info">
                   <div class="acct-name">{g.identity}</div>
                   <div class="acct-email">{g.providerName || g.providerType}{g.hasMail ? ' · Mail' : ''}{g.hasDav ? ' · Calendar/Contacts/Files' : ''}</div>
                 </div>
                 <div class="acct-actions">
                   <button class="btn-tiny" disabled={goaImporting === g.goaId} onclick={() => handleGoaImport(g.goaId)}>
                     {goaImporting === g.goaId ? 'Importing…' : 'Import'}
                   </button>
                 </div>
               </div>
             {/each}
           </div>
           {#if goaError}<div class="error-banner" role="alert">{goaError}</div>{/if}
           {#if goaMsg}<p class="hint" role="status">{goaMsg}</p>{/if}
         </div>
       {/if}

       <div class="form-section">
         <h3>{editingId ? 'Edit account' : 'Add account'}</h3>
       <div class="form-group">
         <label for="acct-name">Account Name</label>
         <input id="acct-name" type="text" bind:value={accountName} placeholder="My Mail" />
       </div>
       <div class="form-group">
         <label for="acct-email">Email Address</label>
          <input id="acct-email" type="email" bind:value={email} placeholder="you@example.com" disabled={!!editingId} oninput={dropForeignServers} />
       </div>
       {#if !editingId && fromFile}
         <p class="hint" role="status">Filled in from a settings file. Your password goes to {destinations.join(', ')}. Check them, then enter the password.</p>
         {#if foreignServers.length}<p class="hint from-file-warning" role="alert">Outside your mail domain: {foreignServers.join(', ')}. Continue only if you know these servers.</p>{/if}
         {#if fileShown && smtpLogin}
           <div class="form-group">
             <label for="acct-smtp-login">SMTP user name</label>
             <input id="acct-smtp-login" type="text" bind:value={smtpLogin} autocomplete="off" />
           </div>
         {/if}
       {/if}
       {#if !editingId}<ServerLookup {email} onFound={useServers} onBusy={(b) => { lookingUp = b }} />{/if}
       {#if !editingId && loginShown}
         <div class="form-group">
           <label for="acct-login">User name</label>
           <input id="acct-login" type="text" bind:value={login.name} autocomplete="off" />
         </div>
       {/if}
       <div class="form-group">
         <label for="acct-pass">Password</label>
         <input id="acct-pass" type="password" bind:value={password} placeholder={editingId ? 'leave blank to keep the current password' : '••••••••'} />
       </div>
       <div class="form-group">
         <label for="acct-color">Colour</label>
         <select id="acct-color" bind:value={color}>
           <option value="">Automatic</option>
           {#each ACCOUNT_COLORS as choice (choice)}<option value={choice}>{choice[0].toUpperCase() + choice.slice(1)}</option>{/each}
         </select>
         <p class="hint">Marks the mail of this account in All Inboxes.</p>
       </div>
       </div>

      
      <div class="form-section">
        <h3>IMAP (Incoming)</h3>
        <div class="form-row">
          <div class="form-group">
            <label for="imap-host">IMAP server</label>
            <input id="imap-host" type="text" bind:value={imapHost} />
          </div>
          <div class="form-group">
            <label for="imap-port">IMAP port</label>
            <input id="imap-port" type="number" bind:value={imapPort} />
          </div>
        </div>
        <div class="form-group checkbox">
          <label>
            <input type="checkbox" bind:checked={imapTls} aria-label="IMAP SSL/TLS" />
            <span>Use SSL/TLS</span>
          </label>
        </div>
      </div>
      
      <div class="form-section">
        <h3>SMTP (Outgoing)</h3>
        <div class="form-row">
          <div class="form-group">
            <label for="smtp-host">SMTP server</label>
            <input id="smtp-host" type="text" bind:value={smtpHost} />
          </div>
          <div class="form-group">
            <label for="smtp-port">SMTP port</label>
            <input id="smtp-port" type="number" bind:value={smtpPort} />
          </div>
        </div>
        <div class="form-group checkbox">
          <label>
            <input type="checkbox" bind:checked={smtpTls} aria-label="SMTP SSL/TLS" />
            <span>Use SSL/TLS</span>
          </label>
        </div>
       </div>

       <div class="form-section">
         <h3>CardDAV / CalDAV</h3>
         <p class="hint">Optional. Calendar and Contacts use this server; leave it empty if you have none. The server address alone (e.g. https://dav.example.com/) is enough: the calendars and address books are found automatically. Clear it to switch Calendar/Contacts off.</p>
         <div class="form-group">
           <label for="dav-url">CalDAV/CardDAV URL</label>
           <input id="dav-url" type="url" placeholder="https://dav.example.com/" bind:value={davUrl} aria-describedby={plainDav ? 'dav-plain' : undefined} />
         </div>
         {#if plainDav}<p class="hint" id="dav-plain">Not encrypted: with http:// the password and your calendar and contacts can be read by others on the network. Use https:// if the server offers it.</p>{/if}
         <div class="form-row">
           <div class="form-group">
             <label for="dav-user">DAV user</label>
             <input id="dav-user" type="text" placeholder="leave blank for IMAP user" bind:value={davUser} />
           </div>
           <div class="form-group">
             <label for="dav-pass">DAV password</label>
             <input id="dav-pass" type="password" placeholder={editingId ? 'leave blank to keep' : 'leave blank for IMAP pass'} bind:value={davPass} />
           </div>
         </div>
       </div>

       {#if editingAccountEmail}{#key editingAccountEmail}<CollectionDefaults email={editingAccountEmail} />{/key}{/if}
      
      <div class="form-section">
        <h3>Sender addresses</h3>
        <div class="form-group">
          <label for="aliases">Other addresses, one per line</label>
          <textarea id="aliases" rows="3" bind:value={aliasLines} placeholder="Name &lt;alias@example.com&gt;" spellcheck="false"></textarea>
        </div>
        <div class="form-group">
          <label for="catch-all">Catch-all domains, one per line</label>
          <textarea id="catch-all" rows="3" bind:value={catchAll} placeholder="example.com&#10;example.org" autocomplete="off" spellcheck="false"></textarea>
          <p class="hint">Enter domains where you receive mail for every address. Replies use the address the message was sent to.</p>
        </div>
      </div>

      <div class="form-section">
        <h3>Signature</h3>
        <div class="form-group checkbox">
          <label>
            <input type="checkbox" bind:checked={sigEnabled} aria-label="Append signature" />
            <span>Append signature to new mail</span>
          </label>
        </div>
        <div class="form-group">
          <label for="sig-text">Signature text</label>
          <textarea id="sig-text" rows="3" bind:value={sigText} placeholder="Best regards&#10;Leo" spellcheck={spellAttrs($preferences).spellcheck} lang={spellAttrs($preferences).lang}></textarea>
        </div>
        <div class="form-group">
          <label for="sig-pos">Position in replies</label>
          <select id="sig-pos" bind:value={sigPosition}>
            <option value="standard">Above the quoted message</option>
            <option value="after_quote">Below the quoted message</option>
          </select>
        </div>
      </div>

      <div class="form-section pgp-section">
      <h3>PGP keys</h3>
      {#if accounts.length > 1}
        <div class="form-group">
          <label for="pgp-account">PGP key of account</label>
          <select id="pgp-account" value={pgpAccount} onchange={(e) => { pgpPicked = (e.currentTarget as HTMLSelectElement).value; pgpErr = ''; pgpMsg = ''; syncPgpAccount() }}>
            {#each accounts as a (a.id)}<option value={a.email}>{a.email}</option>{/each}
          </select>
        </div>
      {:else if pgpAccount}
        <p class="hint">Key for <b>{pgpAccount}</b>.</p>
      {/if}
      <p class="hint">Paste the OpenPGP <b>private</b> key of this account (armored, <code>-----BEGIN PGP PRIVATE KEY-----</code>): it decrypts the mail of this account and signs what you send from it. Public keys of other people let you verify their signatures and encrypt to them.</p>
      <div class="form-group">
        <label for="pgp-private">Private key (armored; several keys, e.g. a GnuPG export, are all added)</label>
        <textarea id="pgp-private" rows="6" bind:value={pgpPrivate} placeholder="Paste the armored private key" spellcheck="false"></textarea>
      </div>
      <div class="form-group">
        <label for="pgp-public">Public keys of other people (optional)</label>
        <textarea id="pgp-public" rows="4" bind:value={pgpPublic} placeholder="Paste the armored public keys" spellcheck="false"></textarea>
      </div>
      <div class="form-group">
        <label for="pgp-passphrase">Passphrase (optional)</label>
        <input id="pgp-passphrase" type="password" bind:value={pgpPassphrase} placeholder="Unlocks the key now; never stored" />
      </div>
      {#if pgpState?.hasPrivateKey}
        {@const ownKeys = pgpState.keys || []}
        {@const anyLocked = ownKeys.some((k) => k.hasPassphrase && !k.unlocked)}
        {@const anyUnlocked = ownKeys.some((k) => k.hasPassphrase && k.unlocked)}
        <div class="pgp-keystate" data-testid="pgp-state">
          <PgpOwnKeys keys={ownKeys} account={pgpAccount} onChanged={refreshPgpState} />
          {#if !ownKeys.some((k) => k.hasPassphrase)}
            {ownKeys.length > 1 ? 'Keys' : 'Key'} stored (not passphrase-protected): encrypted mail is decrypted automatically.
          {:else if !anyLocked}
            {ownKeys.length > 1 ? 'Keys' : 'Key'} stored and <b>unlocked</b>.
            <button class="btn-secondary btn-tiny" onclick={handlePgpLock}>Lock key{ownKeys.length > 1 ? 's' : ''}</button>
          {:else}
            {anyUnlocked ? 'Some keys are' : (ownKeys.length > 1 ? 'Keys stored and' : 'Key stored and')} <b>locked</b>. Enter a passphrase to read encrypted mail (it unlocks every key it opens):
            <div class="pgp-unlock-row">
              <input type="password" aria-label="PGP key passphrase" bind:value={pgpUnlockPass} placeholder="Key passphrase" onkeydown={(e) => { if (e.key === 'Enter') handlePgpUnlock() }} />
              <button class="btn-secondary btn-tiny" onclick={handlePgpUnlock} disabled={pgpLoading || !pgpUnlockPass}>Unlock</button>
              {#if anyUnlocked}<button class="btn-secondary btn-tiny" onclick={handlePgpLock}>Lock keys</button>{/if}
            </div>
          {/if}
        </div>
      {:else if pgpState}
        <p class="hint" data-testid="pgp-state">No private key for this account yet.</p>
        {#if pgpAccount}{#key pgpAccount}<PgpCreateKey account={pgpAccount} onCreated={async () => { pgpErr = ''; pgpMsg = 'PGP key created. Save a backup: without it and the passphrase your encrypted mail cannot be read.'; await refreshPgpState() }} />{/key}{/if}
      {/if}
      {#if pgpState && pgpAccount}{#key pgpAccount}<PgpRestore account={pgpAccount} onRestored={async () => { pgpErr = ''; pgpMsg = 'PGP key restored'; await refreshPgpState() }} />{/key}{/if}
      {#if gnupg?.available}
        <div class="pgp-gnupg" data-testid="pgp-gnupg">
          {#if gnupg.enabled === null}
            <GnupgConsent mode="setup" onDecided={refreshGnupg} />
          {:else}
            <div class="form-group checkbox">
              <label>
                <input type="checkbox" checked={gnupg.enabled === true} onchange={(e) => toggleGnupg(e.currentTarget as HTMLInputElement)} />
                <span>Use the PGP keys of GnuPG on this computer</span>
              </label>
              <p class="hint">For mail Leoposta's own keys cannot open. The keys stay in GnuPG; it asks for their passphrase itself.</p>
            </div>
            {#if gnupg.enabled}<p class="hint">GnuPG keys: {gnupg.keys.flatMap((k) => k.userIds).join(', ') || gnupg.keys.map((k) => k.fingerprint.slice(-16)).join(', ')}</p>{/if}
          {/if}
        </div>
      {/if}
      {#if pgpPublics.length}
        <div class="pgp-publics" data-testid="pgp-publics">
          <div class="pgp-publics-title">Public keys ({pgpPublics.length})</div>
          {#each pgpPublics as k (k.fingerprint)}
            <div class="pgp-public-row">
              <span class="pgp-public-who">{k.userIds.map(u => u.email || u.name).join(', ') || '(no user ID)'}{k.canEncrypt ? '' : ' · cannot encrypt (expired or revoked)'}</span>
              <code class="pgp-public-fp">{k.fingerprint.slice(-16)}</code>
              <button class="btn-tiny btn-tiny-danger" onclick={() => handlePublicRemove(k)} aria-label={`Remove public key ${k.fingerprint}`}>Remove</button>
            </div>
          {/each}
        </div>
      {/if}
      <div class="pgp-status" role="status">
        {#if pgpErr}<span class="pgp-err">{pgpErr}</span>{/if}
        {#if pgpMsg}<span class="pgp-ok">{pgpMsg}</span>{/if}
      </div>
      <div class="pgp-actions">
        <button class="btn-primary" onclick={handlePgpSave} disabled={pgpLoading}>
          {#if pgpLoading}Saving...{:else}Save PGP key{/if}
        </button>
        {#if pgpState?.hasPrivateKey}<button class="btn-secondary" onclick={handlePgpDelete}>{(pgpState.keys?.length || 1) > 1 ? 'Remove all private keys' : 'Remove private key'}</button>{/if}
      </div>
      </div>
      {#if accounts.length}<SmimeSettings accounts={accounts.map((a) => a.email)} />{/if}
      {/if}
    </div>
    {/key}

    {#if page === 'accounts'}
      <div class="modal-footer">
        {#if error}<div class="footer-error" role="alert">{error}</div>{/if}
        <div class="footer-right">
          <button class="btn-primary" onclick={handleSave} disabled={isLoading || lookingUp}>
            {#if isLoading}Saving...{:else}{editingId ? 'Update' : 'Add Account'}{/if}
          </button>
        </div>
      </div>
    {/if}
    </div>
  </div>
</div>

{#if askPlainDav}
  <ConfirmDialog label="Connect without encryption?" confirmLabel="Save Anyway" onConfirm={save} onClose={() => { askPlainDav = false }}>
    <p>The calendar server <strong>{plainDav}</strong> is used without encryption. Anyone on the network between you and the server can read the password, the calendar and the contacts.</p>
    <p>If this account has no DAV password of its own, the password sent is that of your mail account.</p>
  </ConfirmDialog>
{/if}

<style>
  .pgp-gnupg { margin: 10px 0; }
  .footer-error { flex: 1; min-width: 0; margin-right: 12px; color: var(--color-danger); font-size: 13px; }
  .pgp-keystate { font-size: 13px; margin: 8px 0 12px; color: var(--color-text); }
  .pgp-publics { margin: 8px 0 12px; font-size: 13px; }
  .pgp-publics-title { font-weight: 600; margin-bottom: 4px; }
  .pgp-public-row { display: flex; gap: 8px; align-items: center; padding: 3px 0; }
  .pgp-public-who { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .pgp-public-fp { font-size: 11px; color: var(--color-text-secondary); }
  .pgp-unlock-row { display: flex; gap: 8px; margin-top: 6px; }
  .pgp-unlock-row input { flex: 1; }
  .settings-overlay {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: rgba(0, 0, 0, 0.4);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 100;
  }
  
  .settings-modal {
    width: min(900px, calc(100vw - 24px));
    height: min(85vh, 760px);
    flex-direction: row !important;
    background: var(--dialog-bg-color, var(--color-bg));
    border-radius: var(--dialog-radius, var(--radius-lg));
    box-shadow: var(--dialog-shadow, var(--shadow-lg)), inset 0 0 0 1px rgb(255 255 255 / 0.07);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .modal-header {
    display: flex;
    align-items: center;
    flex: none;
    height: 52px;
    padding: 0 9px 0 24px;
    border-bottom: 1px solid var(--color-border);
    box-sizing: border-box;
  }

  .close-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 24px;
    height: 24px;
    margin: 0 5px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: color-mix(in srgb, currentColor 10%, transparent);
    color: inherit;
    cursor: pointer;
  }

  .close-btn:hover {
    background: color-mix(in srgb, currentColor 15%, transparent);
  }

  .close-btn:active {
    background: color-mix(in srgb, currentColor 30%, transparent);
  }

  .modal-body {
    flex: 1;
    overflow-y: auto;
    padding: 18px 24px 24px;
    scrollbar-gutter: stable;
  }
  
  .ok-banner { border-color: var(--color-success) !important; background: color-mix(in srgb, var(--color-success) 10%, transparent) !important; color: var(--color-success) !important; }
  .error-banner {
    padding: 12px 16px;
    background: color-mix(in srgb, var(--color-danger) 10%, transparent);
    border: 1px solid var(--color-danger);
    border-radius: var(--radius-sm);
    color: var(--color-danger);
    font-size: 14px;
    margin-bottom: 16px;
  }
  
  .download-dir { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .download-dir-name { flex: 1; min-width: 0; font-weight: 600; overflow-wrap: anywhere; }

  .modal-footer {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 12px;
    padding: 12px 24px;
    border-top: 1px solid var(--color-border);
    background: var(--color-bg-secondary);
  }
  
  .footer-right {
    display: flex;
    gap: 8px;
  }
  
  .btn-secondary {
    padding: 8px 16px;
    background: transparent;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-size: 14px;
    color: var(--color-text);
    cursor: pointer;
    transition: all var(--transition);
  }
  
  .btn-secondary:hover {
    background: var(--color-hover);
  }
  
  .btn-primary {
    padding: 8px 16px;
    background: var(--color-accent);
    border: none;
    border-radius: var(--radius-sm);
    font-size: 14px;
    font-weight: 500;
    color: var(--color-on-accent);
    cursor: pointer;
    transition: background var(--transition);
  }
  
  .btn-primary:hover {
    background: var(--color-accent-hover);
  }
  
  .btn-primary:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .from-file-warning { color: var(--color-warn); font-weight: 600; }

  .pgp-status {
    font-size: 13px;
  }

  .pgp-status:has(span) {
    min-height: 20px;
    margin-top: 8px;
  }

  .pgp-err {
    color: var(--color-danger);
  }

  .pgp-ok {
    color: var(--color-success);
  }

  .pgp-actions {
    display: flex;
    gap: 8px;
    margin-top: 12px;
  }

  .settings-nav {
    flex: none;
    width: 220px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 14px 10px;
    box-sizing: border-box;
    background: var(--secondary-sidebar-bg-color, var(--color-bg-secondary));
    border-right: 1px solid var(--color-border);
  }

  .nav-item {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 38px;
    padding: 0 12px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background-color var(--motion-hover, 200ms) ease-out;
  }

  .nav-item:hover { background: color-mix(in srgb, currentColor 7%, transparent); }
  .nav-item.active { background: color-mix(in srgb, currentColor 12%, transparent); font-weight: 700; }

  .settings-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .settings-title {
    flex: 1;
    margin: 0;
    font-size: 16px;
    font-weight: 700;
  }

  .rules-empty {
    padding: 36px 24px;
    border: 1px dashed var(--color-border);
    border-radius: var(--card-radius, 12px);
    text-align: center;
    color: var(--color-text-secondary);
  }
  .rules-empty strong { display: block; margin-bottom: 4px; color: var(--color-text); font-size: 15px; }
  .rules-intro { margin-bottom: 14px !important; }
  .rule-card {
    border: 1px solid var(--color-border);
    border-radius: var(--card-radius, 12px);
    background: var(--card-bg-color, var(--color-bg));
    padding: 14px 16px;
    margin-bottom: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .rule-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .rule-cond {
    display: flex;
    gap: 6px;
    align-items: center;
  }

  .rule-cond select,
  .rule-cond input {
    flex: 1;
    min-width: 0;
  }

  .rule-cond select {
    flex: 0 0 150px;
    width: 150px;
  }
  .rule-action select {
    flex: 0 0 auto;
    max-width: 220px;
  }
  .rule-add-cond { align-self: flex-start; }

  .rule-action {
    display: flex;
    gap: 6px;
    align-items: center;
  }

  .rule-action input {
    flex: 1;
  }

  .rule-arrow {
    color: var(--color-text-secondary);
    font-weight: 600;
  }

  .btn-tiny {
    display: inline-flex;
    align-items: center;
    min-height: 26px;
    padding: 0 11px;
    font-size: 13px;
    transition: background-color var(--motion-hover, 120ms) ease-out;
    background: transparent;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    color: var(--color-text);
    cursor: pointer;
  }

  .btn-tiny:hover:not(:disabled) { background: var(--color-hover); }
  .btn-tiny-danger {
    color: var(--color-danger, #e5534b);
    border-color: color-mix(in srgb, var(--color-danger, #e5534b) 40%, var(--color-border));
  }
  .btn-tiny-danger:hover {
    background: color-mix(in srgb, var(--color-danger, #e5534b) 10%, transparent);
  }

  .acct-list-sec { display: flex; flex-direction: column; }
  .acct-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .acct-list { gap: 0; }
  .acct-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 0;
  }
  .acct-row + .acct-row { border-top: 1px solid var(--color-border); }
  .acct-badge {
    margin-left: 6px;
    padding: 1px 7px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--color-accent) 14%, transparent);
    color: var(--color-accent);
    font-size: 11px;
    font-weight: 600;
    vertical-align: 1px;
  }
  .acct-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .acct-name {
    font-weight: 600;
    font-size: 14px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .acct-email {
    font-size: 12px;
    color: var(--color-text-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .acct-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .offline-line { display: flex; gap: 12px; margin: 0 0 8px; font-size: 14px; }
  .offline-what { flex: 0 0 11em; font-size: 13px; font-weight: 500; color: var(--color-text-secondary); }
  .offline-failed { margin: 0 0 12px; font-size: 13px; }
  .offline-failed ul { margin: 4px 0 8px; padding-left: 18px; }
  .offline-folders { margin: 0 0 12px; font-size: 13px; }
  .offline-folders ul { margin: 4px 0 0; padding-left: 18px; }
  .offline-actions { display: flex; justify-content: flex-end; gap: 8px; margin: 4px 0 0; }
  .acct-actions-row {
    display: flex;
    justify-content: flex-start;
  }
  .offline-line:first-of-type { padding-top: 8px; }
  .offline-folders summary { cursor: pointer; }

  @media (max-width: 640px) {
    .settings-modal {
      flex-direction: column !important;
      width: 100vw;
      height: 100dvh;
      border-radius: 0;
    }
    .settings-nav {
      flex-direction: row;
      width: auto;
      padding: 8px 10px;
      overflow-x: auto;
      border-right: none;
      border-bottom: 1px solid var(--color-border);
    }
    .nav-item { flex: none; min-height: 34px; padding: 0 10px; }
    .settings-main { min-height: 0; }
    .modal-header { padding-left: 16px; }
    .modal-body { padding: 14px 14px 20px; }
    .modal-footer { padding: 10px 14px; }
    .rule-cond { flex-wrap: wrap; }
  }
</style>
