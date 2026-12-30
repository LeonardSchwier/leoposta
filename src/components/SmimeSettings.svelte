<script lang="ts">
  import { onMount } from 'svelte'
  import {
    readableFingerprint, smimeAddAuthority, smimeAuthorities, smimeImport, smimeLock, smimeRecipients, smimeRemove,
    smimeRemoveAuthority, smimeRemoveRecipient, smimeStatus, smimeUnlock, smimeRevocations, smimeAddList, smimeRemoveList,
    type SmimeAuthority, type SmimeCertificate, type SmimeRecipient, type SmimeRevocation, type SmimeStatus
  } from '../lib/smime'

  let { accounts }: { accounts: string[] } = $props()

  const MIN = 8
  let picked = $state<string | null>(null)
  const account = $derived(picked && accounts.includes(picked) ? picked : accounts[0])
  let status = $state<SmimeStatus | null>(null)
  let recipients = $state<SmimeRecipient[]>([])
  let authorities = $state<SmimeAuthority[]>([])
  let lists = $state<SmimeRevocation[]>([])
  let crl = $state<File | null>(null)
  let issuerInput = $state<HTMLInputElement>()
  let crlInput = $state<HTMLInputElement>()
  let refreshId = 0
  let file = $state<File | null>(null)
  let fileInput = $state<HTMLInputElement>()
  let filePassword = $state('')
  let passphrase = $state('')
  let repeat = $state('')
  let unlockWith = $state('')
  let busy = $state(false)
  let error = $state('')
  let done = $state('')

  const someLocked = $derived(!!status?.certificates.some((c) => !c.unlocked))
  const someUnlocked = $derived(!!status?.certificates.some((c) => c.unlocked))
  const day = (iso: string) => iso.slice(0, 10)

  async function refresh() {
    const asked = account
    const id = ++refreshId
    const [own, people, trusted, revocations] = await Promise.allSettled([smimeStatus(asked), smimeRecipients(), smimeAuthorities(), smimeRevocations()])
    if (id !== refreshId) return
    if (own.status === 'fulfilled' && asked === account) status = own.value
    if (people.status === 'fulfilled') recipients = people.value || []
    if (trusted.status === 'fulfilled') authorities = trusted.value || []
    if (revocations.status === 'fulfilled') lists = revocations.value || []
    else if (!error) error = 'Could not load revocation lists. Reopen Settings to try again.'
  }

  onMount(() => { void refresh() })

  async function run(action: () => Promise<string>) {
    if (busy) return
    busy = true
    error = ''
    done = ''
    try { done = await action() } catch (e) { error = e instanceof Error ? e.message : String(e) } finally { busy = false }
    await refresh()
  }

  function chooseAccount(email: string) {
    picked = email
    status = null
    error = ''
    done = ''
    void refresh()
  }

  function importFile() {
    if (!file) { error = 'Choose your certificate file (.p12 or .pfx)'; return }
    if (passphrase.length < MIN) { error = `Use a passphrase of at least ${MIN} characters`; return }
    if (passphrase !== repeat) { error = 'The two passphrases differ'; return }
    const chosen = file
    void run(async () => {
      await smimeImport(chosen, filePassword, passphrase, account)
      filePassword = ''
      passphrase = ''
      repeat = ''
      file = null
      if (fileInput) fileInput.value = ''
      return 'Certificate imported. Delete the file or keep it in a safe place.'
    })
  }

  const unlock = () => run(async () => {
    await smimeUnlock(unlockWith, account)
    unlockWith = ''
    return 'Key unlocked (until you lock it, the server restarts, or 15 minutes pass unused)'
  })
  const lock = () => run(async () => { await smimeLock(account); return 'Key locked' })

  function remove(c: SmimeCertificate) {
    if (!confirm(`Remove the certificate and private key of ${c.subject}? Mail encrypted for it cannot be read without them. Keep a copy of the certificate file.`)) return
    void run(async () => { await smimeRemove(c.fingerprint, account); return 'Certificate removed' })
  }

  function forget(r: SmimeRecipient) {
    if (!confirm(`Remove the certificate of ${r.address}? Leoposta learns it again when you open a signed mail from them.`)) return
    void run(async () => { await smimeRemoveRecipient(r); return 'Certificate removed' })
  }

  async function addAuthority(e: Event & { currentTarget: HTMLInputElement }) {
    const input = e.currentTarget
    const chosen = input.files?.[0]
    if (!chosen) return
    await run(async () => {
      const found = await smimeAddAuthority(chosen)
      const question = `Trust "${found.subject}" for S/MIME? It can then confirm any mail address. Compare the SHA-256 fingerprint with the one its operator gave you:\n\n${readableFingerprint(found.fingerprint)}`
      if (!confirm(question)) return ''
      await smimeAddAuthority(chosen, found.fingerprint)
      return `${found.subject} is trusted`
    })
    input.value = ''
  }

  function distrust(a: SmimeAuthority) {
    if (!confirm(`Stop trusting ${a.subject}? Signatures and certificates it confirmed are then not verified.`)) return
    void run(async () => { await smimeRemoveAuthority(a.fingerprint); return 'Certificate authority removed' })
  }

  function importList() {
    const chosen = crl
    if (!chosen) return
    void run(async () => {
      await smimeAddList(chosen, issuerInput?.files?.[0])
      crl = null
      if (crlInput) crlInput.value = ''
      if (issuerInput) issuerInput.value = ''
      return 'Revocation list updated. Reopen the message to check its signature.'
    })
  }

  function removeList(item: SmimeRevocation) {
    if (!confirm(`Remove the revocation list for ${item.issuer}? Mail signed under this authority can no longer be verified.`)) return
    void run(async () => { await smimeRemoveList(item.fingerprint); return 'Revocation list removed' })
  }

  function stateOf(c: SmimeCertificate): string {
    const uses = [c.canSign ? 'sign' : '', c.canEncrypt ? 'encrypt' : ''].filter(Boolean).join(' and ')
    return `${c.expired ? `not valid today (${day(c.notBefore)} to ${day(c.notAfter)})` : `valid until ${day(c.notAfter)}`} · ${uses ? `can ${uses}` : 'cannot sign or encrypt'} · ${c.unlocked ? 'unlocked' : 'locked'}`
  }
</script>

<div class="form-section smime-section" data-testid="smime-settings">
  <h3>S/MIME certificates</h3>
  {#if accounts.length > 1}
    <div class="form-group">
      <label for="smime-account">Certificate of account</label>
      <select id="smime-account" disabled={busy} value={account} onchange={(e) => chooseAccount(e.currentTarget.value)}>
        {#each accounts as email (email)}<option value={email}>{email}</option>{/each}
      </select>
    </div>
  {:else}
    <p class="hint">Certificate for <b>{account}</b>.</p>
  {/if}
  <p class="hint">S/MIME signs and encrypts mail with a certificate from a certificate authority. Import yours as a PKCS#12 file. Leoposta learns the certificates of other people when you open a signed mail from them.</p>

  {#if status?.certificates.length}
    <div class="list" data-testid="smime-own">
      {#each status.certificates as c (c.fingerprint)}
        <div class="row">
          <span class="who"><b>{c.addresses.join(', ') || c.subject}</b><br />Issued by {c.issuer} · {stateOf(c)}</span>
          <button type="button" class="btn-tiny btn-tiny-danger" disabled={busy} onclick={() => remove(c)} aria-label={`Remove certificate ${c.fingerprint.slice(-16)}`}>Remove</button>
        </div>
      {/each}
      {#if !status.canSign && !status.canEncrypt}<p class="warn">None of these certificates can be used for {account} now.</p>{/if}
      <form class="unlock" onsubmit={(e) => { e.preventDefault(); void unlock() }}>
        {#if someLocked}
          <input type="password" autocomplete="off" aria-label="S/MIME key passphrase" placeholder="Key passphrase" bind:value={unlockWith} disabled={busy} />
          <button type="submit" class="btn-secondary btn-tiny" disabled={busy || !unlockWith}>Unlock</button>
        {/if}
        {#if someUnlocked}<button type="button" class="btn-secondary btn-tiny" disabled={busy} onclick={() => void lock()}>Lock S/MIME key</button>{/if}
      </form>
    </div>
  {:else if status}
    <p class="hint" data-testid="smime-own">No certificate for this account yet.</p>
  {/if}

  <div class="form-group">
    <label for="smime-file">Certificate file (.p12 or .pfx)</label>
    <input id="smime-file" type="file" accept=".p12,.pfx,application/x-pkcs12" bind:this={fileInput} disabled={busy} onchange={(e) => { file = e.currentTarget.files?.[0] ?? null }} />
  </div>
  <div class="form-group">
    <label for="smime-file-password">Password of the file</label>
    <input id="smime-file-password" type="password" autocomplete="off" bind:value={filePassword} disabled={busy} />
  </div>
  <div class="form-group">
    <label for="smime-passphrase">Passphrase for the S/MIME key</label>
    <input id="smime-passphrase" type="password" autocomplete="new-password" bind:value={passphrase} disabled={busy} />
    <p class="hint">Leoposta stores the key encrypted with this passphrase and asks for it to sign and to read encrypted mail. It cannot be recovered.</p>
  </div>
  <div class="form-group">
    <label for="smime-repeat">Repeat the S/MIME passphrase</label>
    <input id="smime-repeat" type="password" autocomplete="new-password" bind:value={repeat} disabled={busy} />
  </div>
  <div class="actions">
    <button type="button" class="btn-secondary" disabled={busy} onclick={importFile}>{busy ? 'Working…' : 'Import certificate'}</button>
  </div>

  {#if recipients.length}
    <div class="list" data-testid="smime-recipients">
      <div class="title">Certificates of other people ({recipients.length})</div>
      {#each recipients as r (r.address + r.fingerprint)}
        <div class="row">
          <span class="who">{r.address}{r.expired ? ' · not valid today' : ` · valid until ${day(r.notAfter)}`} · issued by {r.issuer}{r.changed ? ` · replaced one issued by ${r.changed.issuer}` : ''}</span>
          <button type="button" class="btn-tiny btn-tiny-danger" disabled={busy} onclick={() => forget(r)} aria-label={`Remove certificate of ${r.address}`}>Remove</button>
        </div>
      {/each}
    </div>
  {/if}

  <div class="list" data-testid="smime-authorities">
    <div class="title">Certificate authorities you trust</div>
    <p class="hint">Add the root certificate of your company or school only if you know its fingerprint. Public roots are already included.</p>
    {#each authorities as a (a.fingerprint)}
      <div class="row">
        <span class="who">{a.subject} · valid until {day(a.notAfter)}<br /><code>{readableFingerprint(a.fingerprint)}</code></span>
        <button type="button" class="btn-tiny btn-tiny-danger" disabled={busy} onclick={() => distrust(a)} aria-label={`Remove certificate authority ${a.subject}`}>Remove</button>
      </div>
    {/each}
  </div>
  <div class="form-group">
    <label for="smime-authority">Add a root certificate</label>
    <input id="smime-authority" type="file" accept=".crt,.cer,.pem,.der" disabled={busy} onchange={(e) => void addAuthority(e)} />
  </div>

  <div class="list" data-testid="smime-revocations">
    <div class="title">Revocation lists</div>
    <p class="hint">To verify signatures and encrypt to other people, import a current list from each issuing authority, including the root. Checks run locally. Replace each list before it expires.</p>
    {#each lists as item (item.fingerprint)}
      <div class="row">
        <span class="who">{item.issuer} · {item.expires <= Date.now() ? 'expired' : 'expires'} {new Date(item.expires).toLocaleString()}<br /><code>{readableFingerprint(item.fingerprint)}</code></span>
        <button type="button" class="btn-tiny btn-tiny-danger" disabled={busy} onclick={() => removeList(item)} aria-label={`Remove revocation list for ${item.issuer}`}>Remove</button>
      </div>
    {/each}
  </div>
  <div class="form-group">
    <label for="smime-crl">Complete revocation list (.crl, DER or PEM)</label>
    <input id="smime-crl" type="file" accept=".crl,.der,.pem,application/pkix-crl" disabled={busy} bind:this={crlInput} onchange={(e) => { crl = e.currentTarget.files?.[0] ?? null }} />
  </div>
  {#if crl}
    <div class="form-group">
      <label for="smime-crl-issuer">Issuing CA certificate (optional for trusted roots)</label>
      <input id="smime-crl-issuer" type="file" accept=".crt,.cer,.pem,.der" disabled={busy} bind:this={issuerInput} />
      <p class="hint">This verifies the list only. It does not add a trusted root.</p>
    </div>
    <div class="actions">
      <button type="button" class="btn-secondary" disabled={busy} onclick={importList}>Import revocation list</button>
    </div>
  {/if}

  <div role="status">
    {#if error}<span class="err">{error}</span>{/if}
    {#if done}<span class="ok">{done}</span>{/if}
  </div>
</div>

<style>
  .list { margin: 8px 0 12px; font-size: 13px; color: var(--color-text); }
  .title { font-weight: 600; margin-bottom: 4px; }
  .row { display: flex; gap: 8px; align-items: center; padding: 4px 0; }
  .who { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .who code { font-size: 11px; color: var(--color-text-secondary); }
  .unlock { display: flex; gap: 8px; margin-top: 6px; }
  .unlock input { flex: 1; min-width: 0; }
  .actions { margin: 8px 0 12px; }
  .warn { margin: 4px 0; color: var(--color-star); }
  .err { color: var(--color-danger); font-size: 13px; }
  .ok { color: var(--color-success); font-size: 13px; }
</style>
