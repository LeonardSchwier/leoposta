<script lang="ts">
  import Dialog from './Dialog.svelte'
  import { AccountAPI, DefaultsAPI, MailAPI, NewMailAPI, RulesAPI } from '../api'
  import { exportCollection } from '../lib/davExport'
  import { buildSettingsFile, parseSettingsFile, MAX_SETTINGS_BYTES, type FileAccount, type SettingsData } from '../lib/settingsFile'
  import { preferenceChanges, ruleLines, type Change } from '../lib/settingsChanges'
  import { focusOnMount } from './attach'
  import { newMailSwitch } from '../lib/newMailNotify'
  import { loadPreferences } from '../lib/preferences'
  import { setAccounts, setRefreshInterval, store } from '../store'
  import type { RefreshMode } from '../refresh'

  let { onSetUp, onImported }: { onSetUp: (account: FileAccount) => void, onImported: (replacedRules: boolean) => void } = $props()

  let busy = $state(false)
  let error = $state('')
  let notice = $state('')
  let data = $state<SettingsData | null>(null)
  let currentRules = $state(0)
  let changes = $state<Change[]>([])
  let parts = $state({ preferences: true, rules: true, notifications: true, accounts: true })
  let report = $state<{ done: string[], failed: string[] } | null>(null)

  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const localEmail = (email: string) => $store.accounts.find((x) => same(x.email, email))?.email ?? email
  const known = $derived((data?.accounts ?? []).filter((a) => $store.accounts.some((x) => same(x.email, a.email))))
  const missing = $derived((data?.accounts ?? []).filter((a) => !$store.accounts.some((x) => same(x.email, a.email))))
  const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

  async function exportSettings() {
    if (busy) return
    busy = true
    error = ''
    notice = ''
    try {
      const [preferences, { rules }, notifications, accounts] = await Promise.all([MailAPI.preferences(), RulesAPI.get(), NewMailAPI.settings(), AccountAPI.list()])
      const defaults = Object.fromEntries(await Promise.all(accounts.map(async (a) => [a.email, await DefaultsAPI.get(a.email)] as const)))
      const file = buildSettingsFile({ preferences: { ...preferences, refreshInterval: $store.refreshInterval }, rules, notifications, accounts, defaults }, new Date())
      notice = await exportCollection(async () => new Response(file, { headers: { 'Content-Type': 'application/json' } }), 'leoposta-settings.json')
    } catch (e) {
      error = `Export failed: ${message(e).replace(/^Export failed: /, '')}`
    } finally {
      busy = false
    }
  }

  async function choose(e: Event) {
    const input = e.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file || busy) return
    if (file.size > MAX_SETTINGS_BYTES) { error = 'The file is too large to be a settings file.'; return }
    busy = true
    error = ''
    notice = ''
    report = null
    try {
      const parsed = parseSettingsFile(await file.text())
      const [preferences, { rules }] = await Promise.all([MailAPI.preferences(), RulesAPI.get()])
      currentRules = rules.length
      changes = preferenceChanges({ ...preferences, refreshInterval: $store.refreshInterval }, parsed.preferences)
      parts = { preferences: true, rules: true, notifications: true, accounts: true }
      data = parsed
    } catch (failure) {
      error = message(failure)
    } finally {
      busy = false
    }
  }

  async function apply() {
    const file = data
    if (!file || busy) return
    busy = true
    const done: string[] = []
    const failed: string[] = []
    const step = async (name: string, run: () => Promise<unknown>) => {
      try {
        await run()
        done.push(name)
      } catch (e) {
        failed.push(`${name}: ${message(e)}`)
      }
    }
    if (parts.preferences) {
      for (const { name, label } of changes) {
        const value = file.preferences[name]
        await step(label, name === 'refreshInterval' ? async () => setRefresh(value) : () => MailAPI.setPreferences({ [name]: value }))
      }
    }
    const { rules, notifications } = file
    if (parts.rules && rules) await step('Mail rules', () => RulesAPI.save(rules))
    if (parts.notifications && notifications) await step('Notifications', async () => {
      const current = await NewMailAPI.settings()
      const imported = Object.fromEntries(Object.entries(notifications.folders).map(([email, folders]) => [localEmail(email), folders]))
      newMailSwitch.set((await NewMailAPI.save({ enabled: notifications.enabled, folders: { ...current.folders, ...imported } })).enabled)
    })
    if (parts.accounts) {
      for (const a of known) {
        await step(`Account ${a.email}`, async () => {
          const email = localEmail(a.email)
          await AccountAPI.update(email, { ...(a.name ? { name: a.name } : {}), ...(a.signature ? { signature: a.signature } : {}), aliases: a.aliases, catchAll: a.catchAll, ...(a.color ? { color: a.color } : {}) })
          if (a.calendar || a.addressBook) await DefaultsAPI.set({ ...(a.calendar ? { calendar: a.calendar } : {}), ...(a.addressBook ? { addressBook: a.addressBook } : {}) }, email)
        })
      }
    }
    await step('Reload', async () => {
      await loadPreferences()
      setAccounts(await AccountAPI.list())
    })
    report = { done: done.filter((d) => d !== 'Reload'), failed }
    busy = false
    onImported(done.includes('Mail rules'))
  }

  const REFRESH: RefreshMode[] = ['instant', '5m', '15m', '60m', 'off']

  async function setRefresh(value: unknown) {
    const mode = REFRESH.find((m) => m === value)
    if (!mode) throw new Error('unknown value')
    setRefreshInterval(mode)
  }

  const close = () => { if (!busy) data = null }
</script>

<div class="form-section" data-testid="settings-transfer">
  <h3>Export and Import</h3>
  <p class="hint">Preferences, mail rules, notifications and account settings as one file. Passwords and keys are never in it.</p>
  <div class="row">
    <button type="button" class="act" disabled={busy} onclick={exportSettings}>Export Settings…</button>
    <label class="act pick">Import Settings…<input type="file" accept=".json,application/json" aria-label="Import Settings" onchange={choose} /></label>
  </div>
  <p class="hint" role="status">{notice}</p>
  {#if error}<p class="problem" role="alert">{error}</p>{/if}
</div>

{#if data}
  <Dialog label="Import Settings" onClose={close}>
    {#if report}
      <p role="status">{report.done.length ? `${report.done.length} settings imported.` : 'Nothing was imported.'}</p>
      {#if report.failed.length}
        <ul class="problem" role="alert">{#each report.failed as f, i (i)}<li>{f}</li>{/each}</ul>
      {/if}
      {#if missing.length}
        <h4>Accounts not set up here</h4>
        <ul class="missing">
          {#each missing as a (a.email)}
            <li><span>{a.email}</span><button type="button" class="act" aria-label="Set up {a.email}" onclick={() => { data = null; onSetUp(a) }}>Set Up</button></li>
          {/each}
        </ul>
      {/if}
      <div class="actions"><button type="button" class="act suggested" onclick={close} {@attach focusOnMount}>Done</button></div>
    {:else}
      {#if Object.keys(data.preferences).length}
        <label class="part"><input type="checkbox" bind:checked={parts.preferences} />Preferences ({changes.length} change{changes.length === 1 ? '' : 's'})</label>
        <ul class="detail">
          {#each changes as c (c.name)}
            <li>{c.label}: {c.from} → {c.to}{#if c.warning}<strong class="warning">{c.warning}</strong>{/if}</li>
          {/each}
        </ul>
      {/if}
      {#if data.rules}
        <label class="part"><input type="checkbox" bind:checked={parts.rules} />Mail rules ({data.rules.length}, replaces your {currentRules})</label>
        <ul class="detail">
          {#each ruleLines(data.rules) as r, i (i)}
            <li>{r.text}{#if r.warning}<strong class="warning">Moves mail</strong>{/if}</li>
          {/each}
        </ul>
      {/if}
      {#if data.notifications}<label class="part"><input type="checkbox" bind:checked={parts.notifications} />Notifications: {data.notifications.enabled ? 'on' : 'off'}</label>{/if}
      {#if known.length}<label class="part"><input type="checkbox" bind:checked={parts.accounts} />Name, signature, sender addresses and defaults of {known.map((a) => a.email).join(', ')}</label>{/if}
      {#if missing.length}<p class="hint">Not set up here: {missing.map((a) => a.email).join(', ')}. You can set them up after the import.</p>{/if}
      <div class="actions">
        <button type="button" class="act" aria-disabled={busy} onclick={close}>Cancel</button>
        <button type="button" class="act suggested" aria-disabled={busy} onclick={apply}>{busy ? 'Importing…' : 'Import'}</button>
      </div>
    {/if}
  </Dialog>
{/if}

<style>
  .row { display: flex; flex-wrap: wrap; gap: 8px; }
  .pick { position: relative; cursor: pointer; }
  .pick input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
  .pick:focus-within { outline: 2px solid var(--color-accent); outline-offset: 2px; }
  .part { display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px; overflow-wrap: anywhere; }
  .missing { list-style: none; margin: 0 0 8px; padding: 0; }
  .missing li { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; overflow-wrap: anywhere; }
  .problem { color: var(--color-danger); overflow-wrap: anywhere; }
  .hint:empty { display: none; }
  .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
  .detail { margin: 0 0 12px; padding-left: 26px; font-size: 13px; overflow-wrap: anywhere; }
  .detail:empty { display: none; }
  .warning { display: block; color: var(--color-warn); }
  .act {
    display: inline-flex;
    align-items: center;
    min-height: 32px;
    padding: 0 14px;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: 14px;
    cursor: pointer;
  }
  .act:hover { background: var(--color-hover); }
  .act.suggested { background: var(--color-accent); border-color: var(--color-accent); color: var(--color-on-accent); }
  .act.suggested:hover { background: var(--color-accent-hover); }
  .act:disabled, .act[aria-disabled='true'] { opacity: 0.5; cursor: default; }
</style>
