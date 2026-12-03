<script lang="ts">
  // "Use the keys of GnuPG on this computer?" asked once; the answer is kept
  // (server setting `useGnupg`) and changeable in Settings → PGP.
  //  - mode "message": a mail only a GnuPG key can open (pgp_gnupg_available)
  //  - mode "setup":   the setup screen / Settings, shown only while GnuPG has
  //    secret keys and nothing was decided yet
  // Yes means: GnuPG decrypts such mail itself; the key stays in GnuPG and
  // GnuPG's own dialog asks for its passphrase. Leoposta never copies it.
  import { onMount } from 'svelte'
  import { gnupgState, setGnupg, type GnupgState } from '../lib/pgp'

  let { mode = 'setup', keyIds = [], onDecided }: {
    mode?: 'setup' | 'message'
    keyIds?: string[]
    onDecided?: (enabled: boolean) => void | Promise<void>
  } = $props()

  let st = $state<GnupgState | null>(null)
  let busy = $state(false)
  let error = $state('')
  let answered = $state(false)

  const visible = $derived(!answered && (mode === 'message' || (!!st && st.available && st.enabled === null)))

  onMount(async () => {
    try { st = await gnupgState() } catch { st = null }
  })

  async function decide(enabled: boolean) {
    if (busy) return
    busy = true
    error = ''
    try {
      await setGnupg(enabled)
      answered = true
      await onDecided?.(enabled)
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    } finally {
      busy = false
    }
  }
</script>

{#if visible}
  <div class="gnupg-consent" data-testid="gnupg-consent">
    {#if mode === 'message'}
      <p><b>This message is encrypted to your key {keyIds.join(', ')}, which GnuPG on this computer holds.</b></p>
    {:else}
      <p><b>GnuPG on this computer has PGP keys{#if st?.keys.length}: {st.keys.flatMap((k) => k.userIds).slice(0, 3).join(', ')}{/if}.</b></p>
    {/if}
    <p class="explain">Leoposta can let GnuPG decrypt mail that its own keys cannot open. The key stays in GnuPG and is never copied; GnuPG asks for its passphrase in its own window. You can change this in Settings → PGP.</p>
    <div class="row">
      <button type="button" class="primary" onclick={() => decide(true)} disabled={busy}>Use GnuPG keys</button>
      <button type="button" onclick={() => decide(false)} disabled={busy}>Don't use GnuPG</button>
    </div>
    {#if error}<p class="err" role="alert">{error}</p>{/if}
  </div>
{/if}

<style>
  .gnupg-consent { margin: 10px 0 0; padding: 10px 12px; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); font-size: 13px; color: var(--color-text); }
  .gnupg-consent p { margin: 0 0 6px; line-height: 1.45; }
  .explain { color: var(--color-text-secondary); }
  .row { display: flex; gap: 8px; flex-wrap: wrap; }
  .row button { padding: 6px 12px; font-size: 13px; cursor: pointer; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-bg); color: var(--color-text); }
  .row button.primary { background: var(--color-accent); color: var(--color-on-accent); border-color: var(--color-accent); }
  .row button:disabled { opacity: 0.6; cursor: default; }
  .err { color: var(--color-danger); }
</style>
