<script lang="ts">
  import { pgpCreateKey } from '../lib/pgp'

  let { account, onCreated }: { account: string, onCreated: () => void } = $props()

  const MIN = 8
  let passphrase = $state('')
  let repeat = $state('')
  let busy = $state(false)
  let error = $state('')

  async function create() {
    if (busy) return
    if (passphrase.length < MIN) { error = `Use a passphrase of at least ${MIN} characters`; return }
    if (passphrase !== repeat) { error = 'The two passphrases differ'; return }
    busy = true
    error = ''
    try {
      await pgpCreateKey(passphrase, account)
      passphrase = ''
      repeat = ''
      onCreated()
    } catch (e) { error = e instanceof Error ? e.message : String(e) } finally { busy = false }
  }
</script>

<fieldset class="create">
  <legend>Create a new key</legend>
  <label>New passphrase<input type="password" autocomplete="new-password" bind:value={passphrase} /></label>
  <label>Repeat passphrase<input type="password" autocomplete="new-password" bind:value={repeat} /></label>
  <p class="note">The passphrase protects the key and cannot be recovered.</p>
  {#if error}<p class="err" role="alert">{error}</p>{/if}
  <button type="button" disabled={busy} onclick={create}>{busy ? 'Creating…' : 'Create key'}</button>
</fieldset>

<style>
  .create { border: 1px solid var(--color-border); border-radius: var(--radius-sm); padding: 10px 12px; margin: 0 0 12px; display: flex; flex-direction: column; gap: 8px; }
  legend { font-size: 13px; font-weight: 600; padding: 0 4px; }
  label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--color-text-secondary); }
  input { padding: 6px 8px; border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-bg); color: var(--color-text); }
  .note { margin: 0; font-size: 12px; color: var(--color-text-secondary); }
  .err { margin: 0; font-size: 12px; color: var(--color-danger); }
  button { align-self: flex-start; padding: 6px 12px; font-size: 13px; cursor: pointer; border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-bg-secondary); color: var(--color-text); }
</style>
