<script lang="ts">
  import { pgpRemoveOwnKey, pgpSetDefaultKey, pgpKeyFile, type PgpOwnKey } from '../lib/pgp'
  import { exportCollection } from '../lib/davExport'
  import PgpPublish from './PgpPublish.svelte'
  import PgpRecovery from './PgpRecovery.svelte'

  let { keys, account, onChanged }: { keys: PgpOwnKey[], account: string | null, onChanged?: () => void } = $props()

  let busy = $state(false)
  let error = $state('')
  let note = $state('')
  let panel = $state<{ kind: 'publish' | 'recovery', fingerprint: string } | null>(null)

  const shows = (k: PgpOwnKey, kind: 'publish' | 'recovery') => panel?.fingerprint === k.fingerprint && panel.kind === kind
  const toggle = (k: PgpOwnKey, kind: 'publish' | 'recovery') => { panel = shows(k, kind) ? null : { kind, fingerprint: k.fingerprint } }

  const who = (k: PgpOwnKey) => k.userIds.map((u) => u.email || u.name).join(', ') || '(no user ID)'
  const short = (fp: string) => fp.slice(-16)

  async function act(fn: () => Promise<void>) {
    if (busy) return
    busy = true
    error = ''
    try { await fn(); onChanged?.() } catch (e) { error = e instanceof Error ? e.message : String(e) } finally { busy = false }
  }

  const download = (k: PgpOwnKey, part: 'private' | 'public') => act(async () => {
    note = await exportCollection(() => pgpKeyFile(k.fingerprint, part, account), `${part}-key-${short(k.fingerprint)}.asc`)
  })

  function remove(k: PgpOwnKey) {
    if (!confirm(`Remove the private key ${short(k.fingerprint)} (${who(k)}) from Leoposta? Mail encrypted to it can then no longer be read here.`)) return
    void act(() => pgpRemoveOwnKey(k.fingerprint, account))
  }
</script>

<ul class="own-keys">
  {#each keys as k (k.fingerprint)}
    <li data-testid="pgp-own-key">
      <div class="who">{who(k)} {#if k.isDefault}<span class="badge">Default for signing</span>{/if}</div>
      <div class="ids">Key IDs: <code>{k.keyIds.join(', ')}</code></div>
      <div class="state">
        {#if !k.hasPassphrase}not passphrase-protected{:else if k.unlocked}unlocked{:else}locked{/if}
      </div>
      <div class="actions">
        {#if !k.isDefault}<button type="button" class="btn-tiny" disabled={busy} onclick={() => act(() => pgpSetDefaultKey(k.fingerprint, account))}>Make default</button>{/if}
        {#if k.hasPassphrase}<button type="button" class="btn-tiny" disabled={busy} onclick={() => download(k, 'private')}>Save backup</button>{/if}
        <button type="button" class="btn-tiny" disabled={busy} onclick={() => download(k, 'public')}>Save public key</button>
        {#if k.hasPassphrase}<button type="button" class="btn-tiny" aria-expanded={shows(k, 'recovery')} onclick={() => toggle(k, 'recovery')}>Recovery file…</button>{/if}
        <button type="button" class="btn-tiny" aria-expanded={shows(k, 'publish')} onclick={() => toggle(k, 'publish')}>Publish…</button>
        <button type="button" class="btn-tiny btn-tiny-danger" disabled={busy} aria-label={`Remove key ${short(k.fingerprint)}`} onclick={() => remove(k)}>Remove</button>
      </div>
      {#if shows(k, 'recovery')}<PgpRecovery ownKey={k} {account} />{/if}
      {#if shows(k, 'publish')}<PgpPublish ownKey={k} {account} />{/if}
    </li>
  {/each}
</ul>
{#if note}<p class="state" role="status">{note}</p>{/if}
{#if error}<p class="err" role="alert">{error}</p>{/if}

<style>
  .own-keys { list-style: none; margin: 0 0 8px; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .own-keys li { border: 1px solid var(--color-border); border-radius: var(--radius-sm); padding: 8px 10px; font-size: 12px; background: var(--color-bg-secondary); }
  .who { font-weight: 600; font-size: 13px; overflow-wrap: anywhere; }
  .badge { font-weight: 500; font-size: 11px; padding: 1px 6px; margin-left: 6px; border-radius: 8px; background: var(--accent-soft); color: var(--color-success); }
  .ids, .state { color: var(--color-text-secondary); overflow-wrap: anywhere; }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
  .btn-tiny { padding: 3px 8px; font-size: 12px; cursor: pointer; border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-bg); color: var(--color-text); }
  .btn-tiny-danger { border-color: var(--color-danger); color: var(--color-danger); }
  .err { color: var(--color-danger); font-size: 12px; }
</style>
