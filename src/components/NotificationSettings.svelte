<script lang="ts">
  import { onMount, onDestroy } from 'svelte'
  import { NewMailAPI, type NewMailSettings } from '../api'
  import { folderLabel } from '../lib/messageActions'
  import { askNotificationPermission, newMailSwitch } from '../lib/newMailNotify'
  import { store, type Folder, type MailAccount } from '../store'

  let settings = $state<NewMailSettings>({ enabled: false, folders: {} })
  let folders = $state<Record<string, Folder[] | string>>({})
  let loading = $state(true)
  let saving = $state(false)
  let error = $state('')
  let gone = false

  const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
  const watched = (email: string) => settings.folders[email] ?? ['INBOX']

  onMount(async () => {
    try {
      const saved = await NewMailAPI.settings()
      if (gone) return
      settings = saved
      if (saved.enabled) void loadFolders()
    } catch (e) {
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
      const permission = await askNotificationPermission()
      if (gone) return
      saving = false
      if (permission !== 'granted') {
        box.checked = false
        error = permission === 'denied'
          ? 'Notifications are blocked for this page. Allow them in the site settings of your browser, then switch this on again.'
          : 'This browser cannot show notifications.'
        return
      }
    }
    if (!await save({ ...settings, enabled })) box.checked = settings.enabled
    else if (enabled) void loadFolders()
  }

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
      <input type="checkbox" checked={settings.enabled} disabled={loading || saving} onchange={toggle} />
      Notify me about new mail
    </label>
    <p class="hint">Sender and subject appear on the screen, while Leoposta is open.</p>
  </div>
  {#if settings.enabled}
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
          {/if}
        </details>
      </div>
    {/each}
  {/if}
  {#if error}<p class="pgp-err" role="alert">{error}</p>{/if}
</div>
