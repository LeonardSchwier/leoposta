<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import Dialog from './Dialog.svelte'
  import { ContactsAPI, DefaultsAPI } from '../api'
  import { pickCollection } from '../lib/invitation'
  import { contactToVCFObj } from '../lib/vcf'
  import { QUEUED_NOTE } from '../lib/messageActions'
  import { focusOnMount } from './attach'
  import type { Person } from '../lib/messagePeople'

  let { people, onClose }: { people: Person[], onClose: () => void } = $props()

  const first = untrack(() => people[0])
  let email = $state(first?.email ?? '')
  let name = $state(first?.name ?? '')
  let books = $state<{ uri: string, name: string }[]>([])
  let book = $state('')
  let loading = $state(true)
  let busy = $state(false)
  let error = $state('')
  let known = $state('')
  let unchecked = $state('')
  let done = $state('')
  let checking = $state(false)
  let configured = $state(false)
  let checkSeq = 0

  const newUid = () => `leoposta-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`
  let uid = newUid()
  const close = () => { if (!busy) onClose() }
  const message = (e: unknown) => e instanceof Error ? e.message : String(e)

  async function findExisting() {
    const seq = ++checkSeq
    const wanted = email.toLowerCase()
    known = ''
    unchecked = ''
    checking = true
    const found: string[] = []
    let failure = ''
    await Promise.all(books.map(async (b) => {
      try {
        const data = await ContactsAPI.contacts(b.uri, email)
        if (data.contacts?.some((c) => c.emails?.some((e) => e.toLowerCase() === wanted))) found.push(b.name)
      } catch (e) {
        failure = message(e)
      }
    }))
    if (seq !== checkSeq) return
    checking = false
    known = found.sort().join(', ')
    unchecked = failure
  }

  function pick(next: string) {
    email = next
    name = people.find((p) => p.email === next)?.name ?? ''
    error = ''
    uid = newUid()
    void findExisting()
  }

  async function save(e: SubmitEvent) {
    e.preventDefault()
    if (busy || checking) return
    const full = name.trim()
    if (!full) { error = 'Enter a name for this contact.'; return }
    busy = true
    error = ''
    try {
      const saved = await ContactsAPI.saveContact(book, contactToVCFObj({ name: full, email, uid }))
      done = saved?.queued === true ? QUEUED_NOTE : `Added ${full} to ${books.find((b) => b.uri === book)?.name ?? 'the address book'}.`
    } catch (failure) {
      error = message(failure)
    } finally {
      busy = false
    }
  }

  onMount(() => {
    Promise.all([ContactsAPI.addressBooks(), DefaultsAPI.get().catch(() => ({ addressBook: '' }))])
      .then(([data, defaults]) => {
        configured = data.configured
        books = data.addressBooks
        book = pickCollection(books, defaults.addressBook)
        void findExisting()
      })
      .catch((e: unknown) => { error = message(e) })
      .finally(() => { loading = false })
  })
</script>

<Dialog label="Add to Contacts" onClose={close} class="add-contact-dialog">
  {#if loading}
    <p class="hint" role="status">Loading…</p>
  {:else if done}
    <p role="status">{done}</p>
    <div class="actions"><span class="spacer"></span><button type="button" class="suggested" onclick={onClose} {@attach focusOnMount}>Done</button></div>
  {:else if !books.length}
    {#if error}
      <p class="problem" role="alert">{error}</p>
    {:else if configured}
      <p>The CardDAV server has no address book for this account. Create one there first.</p>
    {:else}
      <p>No address book is set up for this account. Add a CardDAV server under Preferences → Accounts.</p>
    {/if}
  {:else}
    <form onsubmit={save}>
      <label>Person
        <select aria-label="Person" value={email} onchange={(e) => pick(e.currentTarget.value)} disabled={busy}>
          {#each people as p (p.email)}<option value={p.email}>{p.role}: {p.email}</option>{/each}
        </select>
      </label>
      <label>Name
        <input type="text" aria-label="Name" bind:value={name} autocomplete="off" />
      </label>
      <label>Address book
        <select aria-label="Address book" bind:value={book} disabled={busy}>
          {#each books as b (b.uri)}<option value={b.uri}>{b.name}</option>{/each}
        </select>
      </label>
      {#if known}<p class="hint" role="status">Already in {known}.</p>{/if}
      {#if unchecked}<p class="hint" role="status">Could not check for an existing contact: {unchecked}</p>{/if}
      {#if error}<p class="problem" role="alert">{error}</p>{/if}
      <div class="actions">
        <button type="button" onclick={close} disabled={busy}>Cancel</button>
        <span class="spacer"></span>
        <button type="submit" class="suggested" disabled={busy || checking}>{known ? 'Add Anyway' : 'Add'}</button>
      </div>
    </form>
  {/if}
</Dialog>

<style>
  form { display: flex; flex-direction: column; gap: 10px; }
  label { display: flex; flex-direction: column; gap: 4px; font-weight: 700; }
  input, select {
    min-height: 34px;
    min-width: 0;
    padding: 0 10px;
    border: none;
    border-radius: var(--button-radius, 9px);
    background: color-mix(in srgb, currentColor 8%, transparent);
    color: inherit;
    font: inherit;
    font-weight: 400;
  }
  select option { background: var(--color-surface); color: var(--color-text); }
  p { margin: 0; overflow-wrap: anywhere; }
  .hint { color: var(--color-text-secondary); }
  .problem { color: var(--color-danger); }
  .actions { display: flex; gap: 6px; margin-top: 6px; }
  .spacer { flex: 1; }
  .actions button {
    min-height: 34px;
    padding: 0 16px;
    border: none;
    border-radius: var(--button-radius, 9px);
    background: color-mix(in srgb, currentColor 10%, transparent);
    color: inherit;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  .actions button:hover { background: color-mix(in srgb, currentColor 15%, transparent); }
  .actions .suggested { background: var(--color-accent); color: var(--color-on-accent); }
  .actions .suggested:hover:not(:disabled) { background: var(--color-accent-hover); }
  .actions button:disabled { opacity: 0.5; cursor: default; }
</style>
