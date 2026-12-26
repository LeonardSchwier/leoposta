<script lang="ts">
  import { restoreKey } from '../lib/pgpPublish'

  let { account, onRestored }: { account: string, onRestored: () => void } = $props()

  const MIN = 8
  let open = $state(false)
  let picked = $state<File | null>(null)
  let phrase = $state('')
  let passphrase = $state('')
  let repeat = $state('')
  let busy = $state(false)
  let error = $state('')

  function close() {
    open = false
    picked = null
    phrase = ''
    passphrase = ''
    repeat = ''
    error = ''
  }

  async function restore() {
    if (busy) return
    if (!picked || !phrase.trim()) { error = 'Choose the recovery file and enter the phrase'; return }
    if (picked.size > 900_000) { error = 'This is not a recovery file'; return }
    if (passphrase.length < MIN) { error = `Use a passphrase of at least ${MIN} characters`; return }
    if (passphrase !== repeat) { error = 'The two passphrases differ'; return }
    busy = true
    error = ''
    const target = account
    try {
      const data = { file: await picked.text(), phrase, passphrase }
      let result = await restoreKey(data, target)
      if (!result.restored) {
        if (!confirm(`This account already has the key ${result.exists.slice(-16)}. Replace it with the one from the recovery file? Its passphrase becomes the new one. Subkeys, names and addresses added to the stored key since the file was made are lost.`)) return
        result = await restoreKey({ ...data, replace: true }, target)
      }
      close()
      onRestored()
    } catch (e) { error = e instanceof Error ? e.message : String(e) } finally { busy = false }
  }
</script>

<div class="restore">
  {#if !open}
    <button type="button" onclick={() => { open = true }}>Restore from a recovery file…</button>
  {:else}
    <div class="fields" data-testid="pgp-restore">
      <div class="form-group">
        <label for="pgp-restore-file">Recovery file</label>
        <input id="pgp-restore-file" type="file" accept=".asc,.pgp,.gpg" onchange={(e) => { picked = e.currentTarget.files?.[0] ?? null }} />
      </div>
      <div class="form-group">
        <label for="pgp-restore-phrase">Recovery phrase</label>
        <input id="pgp-restore-phrase" type="text" autocomplete="off" spellcheck="false" bind:value={phrase} />
      </div>
      <div class="form-group">
        <label for="pgp-restore-pass">Passphrase for the restored key</label>
        <input id="pgp-restore-pass" type="password" autocomplete="new-password" bind:value={passphrase} />
      </div>
      <div class="form-group">
        <label for="pgp-restore-repeat">Repeat the passphrase for the restored key</label>
        <input id="pgp-restore-repeat" type="password" autocomplete="new-password" bind:value={repeat} />
      </div>
      {#if error}<p class="err" role="alert">{error}</p>{/if}
      <div class="row">
        <button type="button" disabled={busy} onclick={restore}>{busy ? 'Restoring…' : 'Restore key'}</button>
        <button type="button" disabled={busy} onclick={close}>Cancel</button>
      </div>
    </div>
  {/if}
</div>

<style>
  .restore { margin: 0 0 12px; font-size: 13px; }
  .fields { display: flex; flex-direction: column; }
  .row { display: flex; gap: 6px; }
  button { padding: 4px 10px; font-size: 12px; cursor: pointer; border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-bg-secondary); color: var(--color-text); }
  .err { margin: 0; color: var(--color-danger); font-size: 12px; }
</style>
