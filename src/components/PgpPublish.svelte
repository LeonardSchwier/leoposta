<script lang="ts">
  import { onMount } from 'svelte'
  import type { PgpOwnKey } from '../lib/pgp'
  import { uploadKey, sendVerification, wkdList, wkdKey, type Uploaded, type WkdEntry } from '../lib/pgpPublish'
  import { exportCollection } from '../lib/davExport'

  let { ownKey, account }: { ownKey: PgpOwnKey, account: string | null } = $props()

  const POLICY = '# Web Key Directory policy\n'
  const STATES = {
    unpublished: 'not searchable by this address',
    pending: 'open the link in the mail from keys.openpgp.org',
    published: 'searchable by this address',
    revoked: 'revoked'
  }

  let busy = $state(false)
  let error = $state('')
  let note = $state('')
  let uploaded = $state<Uploaded | null>(null)
  let entries = $state<WkdEntry[]>([])

  const short = $derived(ownKey.fingerprint.slice(-16))
  const ids = $derived(ownKey.userIds.map((u) => [u.name, u.email && `<${u.email}>`].filter(Boolean).join(' ')).join(', '))

  async function act(fn: () => Promise<void>) {
    if (busy) return
    busy = true
    error = ''
    note = ''
    try { await fn() } catch (e) { error = e instanceof Error ? e.message : String(e) } finally { busy = false }
  }

  onMount(() => { void act(async () => { entries = await wkdList(ownKey.fingerprint, account) }) })

  function upload() {
    if (!confirm(`Upload the public key ${short} to keys.openpgp.org?\n\nThis becomes public: the public key, its fingerprint and its user IDs (${ids}). Everything in the public key is sent, including comments, a photo if it has one, and certifications that others made. The server shows an address only after you confirm it by mail. An upload cannot be fully undone. Your private key is not sent.`)) return
    void act(async () => { uploaded = await uploadKey(ownKey.fingerprint, account) })
  }

  function verify(address: string) {
    const token = uploaded?.token
    if (!token) return
    if (!confirm(`Ask keys.openpgp.org to send a confirmation mail to ${address}?\n\nWhen you open the link in it, anyone can find this key by searching for ${address}, and sees the name that belongs to it. You can remove the address again on keys.openpgp.org, but this cannot be fully undone: copies that others downloaded stay.`)) return
    void act(async () => {
      const { status } = await sendVerification(ownKey.fingerprint, token, address, account)
      uploaded = { token, status: { ...uploaded?.status, ...status } }
    })
  }

  const saveKey = (entry: WkdEntry) => act(async () => {
    note = await exportCollection(() => wkdKey(ownKey.fingerprint, entry.address, account), entry.name)
  })

  const savePolicy = () => act(async () => {
    note = await exportCollection(async () => new Response(POLICY, { headers: { 'Content-Type': 'application/octet-stream' } }), 'policy')
  })
</script>

<div class="panel" data-testid="pgp-publish">
  <h4>keys.openpgp.org</h4>
  <p class="hint">A public key server. Others can then look up your key. Only the public key is sent.</p>
  <button type="button" disabled={busy} onclick={upload}>Upload public key…</button>
  {#if uploaded}
    <p class="hint" role="status">The key is on keys.openpgp.org.</p>
    {#each Object.entries(uploaded.status) as [address, state] (address)}
      <div class="row">
        <span>{address}: {STATES[state]}</span>
        {#if state === 'unpublished' || state === 'pending'}<button type="button" disabled={busy} onclick={() => verify(address)}>Send confirmation mail to {address}</button>{/if}
      </div>
    {/each}
  {/if}

  {#if entries.length}
    <h4>Web Key Directory (your own domain)</h4>
    <p class="hint">Only for a domain whose web server you control. Nothing is sent from here: copy the files to that web server. Then anyone can download your public key with its name and address, and copies that others took cannot be taken back.</p>
    {#each entries as entry (entry.address)}
      <div class="entry">
        <div>Key file for {entry.address}, with one of these two addresses:</div>
        <code>{entry.advanced}</code>
        <code>{entry.direct}</code>
        <button type="button" disabled={busy} onclick={() => saveKey(entry)}>Save key file</button>
        <div>Policy file, beside the folder “hu”:</div>
        <code>{entry.advancedPolicy}</code>
        <code>{entry.directPolicy}</code>
        <button type="button" disabled={busy} onclick={savePolicy}>Save policy file</button>
      </div>
    {/each}
    <p class="hint">Serve both files with the header “Access-Control-Allow-Origin: *”, the key file as application/octet-stream.</p>
  {/if}
  {#if note}<p class="hint" role="status">{note}</p>{/if}
  {#if error}<p class="err" role="alert">{error}</p>{/if}
</div>

<style>
  .panel { margin-top: 8px; border-top: 1px solid var(--color-border); padding-top: 8px; }
  h4 { margin: 8px 0 4px; font-size: 13px; font-weight: 600; }
  .hint { margin: 4px 0; color: var(--color-text-secondary); }
  .row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 4px; overflow-wrap: anywhere; }
  .entry { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; margin: 6px 0; }
  code { font-size: 11px; overflow-wrap: anywhere; user-select: all; }
  button { padding: 3px 8px; font-size: 12px; cursor: pointer; border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-bg); color: var(--color-text); }
  .err { color: var(--color-danger); }
</style>
