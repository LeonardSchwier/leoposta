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

<div class="create">
  <h4>Create a new key</h4>
  <div class="form-group">
    <label for="pgp-new-pass">New passphrase</label>
    <input id="pgp-new-pass" type="password" autocomplete="new-password" bind:value={passphrase} />
    <p class="hint">The passphrase protects the key and cannot be recovered.</p>
  </div>
  <div class="form-group">
    <label for="pgp-repeat-pass">Repeat passphrase</label>
    <input id="pgp-repeat-pass" type="password" autocomplete="new-password" bind:value={repeat} />
  </div>
  {#if error}<p class="err" role="alert">{error}</p>{/if}
  <button type="button" disabled={busy} onclick={create}>{busy ? 'Creating…' : 'Create key'}</button>
</div>

<style>
  .create { margin: 0 0 12px; display: flex; flex-direction: column; }
  h4 { margin: 0; font-size: 13px; font-weight: 600; }
  .err { margin: 0 0 8px; font-size: 12px; color: var(--color-danger); }
  button { align-self: flex-start; padding: 6px 12px; font-size: 13px; cursor: pointer; border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-bg-secondary); color: var(--color-text); }
</style>
