<script lang="ts">
  import type { PgpOwnKey } from '../lib/pgp'
  import { createRecoveryFile, type Recovery } from '../lib/pgpPublish'
  import { exportCollection } from '../lib/davExport'

  let { ownKey, account }: { ownKey: PgpOwnKey, account: string | null } = $props()

  let passphrase = $state('')
  let made = $state<Recovery | null>(null)
  let busy = $state(false)
  let error = $state('')
  let note = $state('')

  async function act(fn: () => Promise<void>) {
    if (busy) return
    busy = true
    error = ''
    note = ''
    try { await fn() } catch (e) { error = e instanceof Error ? e.message : String(e) } finally { busy = false }
  }

  const create = () => act(async () => {
    made = await createRecoveryFile(ownKey.fingerprint, passphrase, account)
    passphrase = ''
  })

  const save = () => act(async () => {
    const file = made?.file
    if (file) note = await exportCollection(async () => new Response(file), `recovery-key-${ownKey.fingerprint.slice(-16)}.asc`)
  })
</script>

<div class="panel" data-testid="pgp-recovery">
  {#if made}
    <p>Your recovery phrase:</p>
    <code class="phrase" data-testid="recovery-phrase">{made.phrase}</code>
    <p class="hint">Write it down now. It is not stored and is not shown again. Anyone who has the phrase and the file has your private key, so keep them apart.</p>
    <div class="row">
      <button type="button" disabled={busy} onclick={save}>Save recovery file</button>
      <button type="button" disabled={busy} onclick={() => { made = null; note = '' }}>Done</button>
    </div>
  {:else}
    <p class="hint">A recovery file holds your private key, encrypted with a new recovery phrase. With both you get the key back, even if you forget the passphrase.</p>
    <div class="form-group">
      <label for="pgp-recovery-pass">Passphrase of this key</label>
      <input id="pgp-recovery-pass" type="password" autocomplete="current-password" bind:value={passphrase} />
    </div>
    <div class="row">
      <button type="button" disabled={busy || !passphrase} onclick={create}>Create recovery file</button>
    </div>
  {/if}
  {#if note}<p class="hint" role="status">{note}</p>{/if}
  {#if error}<p class="err" role="alert">{error}</p>{/if}
</div>

<style>
  .panel { margin-top: 8px; border-top: 1px solid var(--color-border); padding-top: 8px; }
  .hint { margin: 4px 0; color: var(--color-text-secondary); }
  .phrase { display: block; font-size: 14px; overflow-wrap: anywhere; user-select: all; }
  .row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  button { padding: 3px 8px; font-size: 12px; cursor: pointer; border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-bg); color: var(--color-text); }
  .err { color: var(--color-danger); }
</style>
