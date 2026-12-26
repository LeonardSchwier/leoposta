<script lang="ts">
  import { onMount, onDestroy } from 'svelte'
  import { NewMailAPI, type NewMailSettings } from '../api'
  import { folderLabel } from '../lib/messageActions'
  import { askNotificationPermission, newMailSwitch, notificationState } from '../lib/newMailNotify'
  import { store, type Folder, type MailAccount } from '../store'

  let settings = $state<NewMailSettings>({ enabled: false, folders: {} })
  let folders = $state<Record<string, Folder[] | string>>({})
  let loading = $state(true)
  let saving = $state(false)
  let error = $state('')
  let failed = $state(false)
  let permission = $state(notificationState())
  let gone = false

  const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
  const watched = (email: string) => settings.folders[email] ?? ['INBOX']

  onMount(async () => {
    try {
      const saved = await NewMailAPI.settings()
      if (gone) return
      settings = saved
      newMailSwitch.set(saved.enabled)
      if (saved.enabled) void loadFolders()
    } catch (e) {
      if (!gone) failed = true
      if (!gone) error = `Notification settings could not be loaded: ${message(e)}`
    } finally {
      if (!gone) loading = false
    }
  })
  onDestroy(() => { gone = true })

  async function loadFolders() {
    await Promise.all($store.accounts.map(async (account: MailAccount) => {
      if (account.passwordLocked) {
        folders[account.email] = 'The password of this account cannot be read. Enter it again under Accounts.'
        return
      }
      try {
        const list = (await NewMailAPI.foldersOf(account.email)).folders ?? []
        if (!gone) folders[account.email] = list.filter((f) => !f.noselect)
      } catch (e) {
        if (!gone) folders[account.email] = `Folders could not be loaded: ${message(e)}`
      }
    }))
  }

  async function save(next: NewMailSettings): Promise<boolean> {
    saving = true
    error = ''
    try {
      const saved = await NewMailAPI.save(next)
      newMailSwitch.set(saved.enabled)
      if (!gone) settings = saved
      return true
    } catch (e) {
      if (!gone) error = `Not saved: ${message(e)}`
      return false
    } finally {
      if (!gone) saving = false
    }
  }

  async function toggle(e: Event) {
    const box = e.currentTarget as HTMLInputElement
    const enabled = box.checked
    error = ''
    if (enabled) {
      saving = true
      const answer = await askNotificationPermission()
      if (gone) return
      saving = false
      permission = notificationState()
      if (answer !== 'granted') {
        box.checked = false
        error = answer === 'denied'
          ? 'Notifications are blocked for this page. Allow them in the site settings of your browser, then switch this on again.'
          : 'This browser cannot show notifications.'
        return
      }
    }
    if (!await save({ ...settings, enabled })) box.checked = settings.enabled
    else if (enabled) void loadFolders()
  }

  async function allow() {
    await askNotificationPermission()
    if (!gone) permission = notificationState()
  }

  const missing = (email: string, list: Folder[]) => watched(email).filter((id) => !list.some((f) => f.id === id))

  async function choose(email: string, folder: string, e: Event) {
    const box = e.currentTarget as HTMLInputElement
    const rest = watched(email).filter((f) => f !== folder)
    const list = box.checked ? [...rest, folder] : rest
    if (!await save({ ...settings, folders: { ...settings.folders, [email]: list } })) box.checked = !box.checked
  }
</script>

<div class="form-section" data-testid="notification-settings">
  <h3>Notifications</h3>
  <div class="form-group checkbox">
    <label>
      <input type="checkbox" checked={settings.enabled} disabled={loading || saving || failed} onchange={toggle} />
      Notify me about new mail
    </label>
    <p class="hint">Sender and subject appear on the screen, while Leoposta is open.</p>
  </div>
  {#if settings.enabled}
    {#if permission !== 'granted'}
      <div class="form-group">
        {#if permission === 'ask'}
          <p class="hint" role="status">This browser has not allowed notifications yet.</p>
          <button type="button" class="btn-secondary" onclick={allow}>Allow notifications</button>
        {:else}
          <p class="hint" role="status">{permission === 'denied' ? 'This browser blocks notifications for Leoposta. Allow them in its site settings.' : 'This browser cannot show notifications.'}</p>
        {/if}
      </div>
    {/if}
    {#each $store.accounts as account (account.email)}
      {@const list = folders[account.email]}
      <div class="form-group">
        <details>
          <summary>Folders that notify for {account.email}</summary>
          {#if list === undefined}
            <p class="hint" role="status">Loading folders…</p>
          {:else if typeof list === 'string'}
            <p class="hint">{list}</p>
          {:else}
            {#each list as f (f.id)}
              <div class="form-group checkbox">
                <label>
                  <input type="checkbox" checked={watched(account.email).includes(f.id)} disabled={saving} onchange={(e) => choose(account.email, f.id, e)} />
                  {folderLabel(list, f.id)}
                </label>
              </div>
            {/each}
            {#each missing(account.email, list) as id (id)}
              <div class="form-group checkbox">
                <label>
                  <input type="checkbox" checked disabled={saving} onchange={(e) => choose(account.email, id, e)} />
                  {id} (no longer there)
                </label>
              </div>
            {/each}
          {/if}
        </details>
      </div>
    {/each}
  {/if}
  {#if error}<p class="pgp-err" role="alert">{error}</p>{/if}
</div>
