<script lang="ts">
  import { exportCollection, exportFileName } from '../lib/davExport'
  import { createDebouncer } from '../lib/debounce'
  import Icon from './Icon.svelte'
  import { onMount, tick } from 'svelte'
  import { ContactsAPI, DefaultsAPI, type ApiContact } from '../api'
  import { pickCollection } from '../lib/invitation'
  import { contactToVCFObj, cardExtras, type ValueRow } from '../lib/vcf'
  import { contactPhoto } from '../lib/contactPhoto'
  import { QUEUED_NOTE } from '../lib/messageActions'
  import Dialog from './Dialog.svelte'
  import MergeContacts from './MergeContacts.svelte'
  import ContactMail from './ContactMail.svelte'
  import type { MailMessage } from '../store'
  import { focusOnMount } from './attach'

  let { showToast, onOpenMail }: { showToast: (message: string, ms?: number) => void, onOpenMail: (message: MailMessage) => void } = $props()

  let mailOf = $state<{ name: string, addresses: string[] } | null>(null)

  const addressesOf = (c: ApiContact) => (c.emails?.length ? c.emails : c.email ? [c.email] : []).filter((a) => /^[^\s@<>"]+@[^\s@<>"]+$/.test(a)).slice(0, 10)

  interface Book { uri: string; name: string; canWrite?: boolean }
  let books = $state<Book[]>([])
  let configured = $state(true)
  let editingContact = $state<ApiContact | null>(null)
  let currentBook = $state<Book | null>(null)
  let contacts = $state<ApiContact[]>([])
  let loading = $state(false)
  let busy = $state(false)
  let err = $state('')
  let q = $state('')
  let shownSearch = $state('')
  let loadSeq = 0
  let selectedUid = $state<string | null>(null)
  let showEditor = $state(false)
  let editingUid = $state<string | null>(null)
  let fName = $state('')
  let fEmails = $state<ValueRow[]>([{ value: '' }])
  let fPhones = $state<ValueRow[]>([{ value: '' }])
  let fBirthday = $state('')
  let initialBirthday = ''
  let fPhoto = $state('')
  let photoChanged = false
  let initialPhoto = ''
  let fOrg = $state('')
  let fNotes = $state('')
  let fWebsite = $state('')
  let fStreet = $state('')
  let fCity = $state('')
  let fRegion = $state('')
  let fZip = $state('')
  let fBookUri = $state('')

  const focusName = (el: HTMLElement) => { void tick().then(() => { if (!busy) focusOnMount(el) }) }

  let defaultBook = $state('')
  let offlineCopy = $state(false)
  let merging = $state(false)

  async function loadBooks() {
    try {
      const [data, defaults] = await Promise.all([ContactsAPI.addressBooks(), DefaultsAPI.get().catch(() => ({ addressBook: '' }))])
      configured = data.configured
      offlineCopy = data.offline
      books = data.addressBooks || []
      defaultBook = defaults.addressBook
      err = ''
      if (books.length && !currentBook) currentBook = books.find((b) => b.uri === defaultBook) || books[0]
      if (currentBook && !books.find(b => b.uri === currentBook!.uri)) currentBook = books[0] || null
    } catch (e) { err = e instanceof Error ? e.message : String(e); books = []; currentBook = null; contacts = [] }
  }

  async function reload() {
    await loadBooks()
    if (!err) await loadContacts(q)
  }

  async function loadContacts(search?: string) {
    if (!currentBook) return
    const seq = ++loadSeq
    try {
      loading = true
      const data = await ContactsAPI.contacts(currentBook.uri, search)
      if (seq !== loadSeq) return
      contacts = data.contacts || []
      shownSearch = search?.trim() ?? ''
      offlineCopy = data.offline === true
      err = ''
    } catch (e) {
      if (seq === loadSeq) err = e instanceof Error ? e.message : String(e)
    } finally {
      if (seq === loadSeq) loading = false
    }
  }

  function rows(list: string[] | undefined, single: string | undefined): ValueRow[] {
    const values = list?.length ? list : single ? [single] : []
    return values.length ? values.map((value, at) => ({ value, was: value, at })) : [{ value: '' }]
  }

  let photoRequest = 0
  let converting = $state(false)

  function closeEditor() {
    if (busy) return
    dismissEditor()
  }

  function dismissEditor() {
    photoRequest++
    converting = false
    showEditor = false
    editingContact = null
  }

  async function choosePhoto(e: Event) {
    const input = e.target as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    const request = ++photoRequest
    converting = true
    try {
      const photo = await contactPhoto(file)
      if (request !== photoRequest) return
      fPhoto = photo
      photoChanged = true
    } catch {
      if (request === photoRequest) showToast('This picture cannot be read', 5000)
    } finally {
      if (request === photoRequest) converting = false
    }
  }

  function openCreate() {
    if (busy) return
    editingUid = null
    editingContact = null
    fName = ''; fEmails = [{ value: '' }]; fPhones = [{ value: '' }]; fOrg = ''
    fBirthday = initialBirthday = ''; fPhoto = initialPhoto = ''; photoChanged = false
    fNotes = ''; fWebsite = ''
    fStreet = ''; fCity = ''; fRegion = ''; fZip = ''
    fBookUri = pickCollection(books, defaultBook, currentBook?.uri)
    showEditor = true
  }

  function openEdit(c: ApiContact) {
    if (busy) return
    selectedUid = c.uid
    editingUid = c.uid
    editingContact = c
    fBookUri = c.bookUri || currentBook?.uri || ''
    fEmails = rows(c.emails, c.email)
    fPhones = rows(c.phones, c.phone)
    const extras = cardExtras(c.vcf ?? '')
    fBirthday = initialBirthday = extras.birthday
    fPhoto = initialPhoto = extras.photo
    photoChanged = false
    fOrg = c.org || c.organization || ''
    fName = c.name || c.displayName || ''
    fNotes = c.notes || ''
    fWebsite = c.website || ''
    fStreet = c.adr?.street || ''
    fCity = c.adr?.locality || ''
    fRegion = c.adr?.region || ''
    fZip = c.adr?.postalCode || ''
    showEditor = true
  }

  async function saveContact(e: SubmitEvent) {
    e.preventDefault()
    if (busy || converting) return
    if (!fName.trim() && ![...fEmails, ...fPhones].some((r) => r.value.trim())) { showToast('Add a name, email, or phone'); return }
    const targetUri = editingUid ? (currentBook?.uri || fBookUri) : (fBookUri || currentBook?.uri || books[0]?.uri || '')
    if (!targetUri) { showToast('No address book available'); return }
    try {
      busy = true
      const form = e.currentTarget as HTMLFormElement
      form.closest<HTMLElement>('[role="dialog"]')?.focus()
      const orig = editingUid ? editingContact : null
      const uid = editingUid || ('leoposta-' + crypto.randomUUID())
      const vcf = contactToVCFObj({
        name: fName, org: fOrg,
        emails: $state.snapshot(fEmails), phones: $state.snapshot(fPhones),
        birthday: fBirthday === initialBirthday ? undefined : fBirthday,
        photo: photoChanged ? fPhoto || null : undefined,
        notes: fNotes, website: fWebsite,
        addressComponents: { street: fStreet, locality: fCity, region: fRegion, postalCode: fZip, country: orig?.adr?.country || '' },
        uid,
      }, orig?.vcf)
      const saved = await ContactsAPI.saveContact(targetUri, vcf, orig?.href)
      dismissEditor()
      contacts = contacts.filter(c => c.uid !== uid)
      showToast(saved?.queued === true ? QUEUED_NOTE : editingUid ? 'Contact updated' : 'Contact created')
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 5000)
      return
    } finally { busy = false }
    await loadContacts(q)
  }

  async function deleteContact(c: { uid: string, href?: string }) {
    const bookUri = currentBook?.uri || fBookUri || books[0]?.uri || ''
    if (busy || !bookUri) return
    if (!confirm('Delete this contact?')) return
    try {
      busy = true
      const removed = await ContactsAPI.deleteContact(bookUri, c.uid, c.href)
      if (showEditor) dismissEditor()
      selectedUid = null
      contacts = contacts.filter(row => row.uid !== c.uid)
      showToast(removed?.queued === true ? QUEUED_NOTE : 'Contact deleted')
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 5000)
      return
    } finally { busy = false }
    await loadContacts(q)
  }

  async function exportVcf() {
    if (!currentBook) return
    try {
      busy = true
      const note = await exportCollection(() => ContactsAPI.exportVCF(currentBook!.uri), exportFileName(currentBook.name, 'vcf'))
      if (note) showToast(note, 4000)
    } catch (e) { showToast(e instanceof Error ? e.message : String(e), 5000) } finally { busy = false }
  }

  function handleImportVcf(file: File) {
    const reader = new FileReader()
    reader.onload = async () => {
      const vcf = String(reader.result || '')
      if (!currentBook) return
      try {
        busy = true
        const r = await ContactsAPI.importVCF(currentBook.uri, vcf)
        await loadContacts(q)
        const failed = r.failed?.length ? `, ${r.failed.length} rejected: ${r.failed[0].error}` : ''
        showToast(`Imported ${r.imported} of ${r.total} contact(s)${failed}`, failed ? 6000 : 3000)
      } catch (e) { showToast(e instanceof Error ? e.message : String(e), 5000) } finally { busy = false }
    }
    reader.onerror = () => showToast('Could not read the file', 5000)
    reader.readAsText(file)
  }

  function importVcf(e: Event) {
    const input = e.target as HTMLInputElement
    const file = input.files?.[0]
    if (file) handleImportVcf(file)
    input.value = ''
  }

  const searchDebounce = createDebouncer(250)
  function onSearch() {
    searchDebounce.run(() => loadContacts(q))
  }

  onMount(() => { loadBooks().then(() => loadContacts()) })

  function initial(name: string): string {
    const n = (name || '').trim()
    const parts = n.split(/\s+/)
    if (parts.length >= 2) return (parts[0][0] || '') + (parts[1][0] || '')
    return n.slice(0, 1)
  }
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape' && showEditor && !e.defaultPrevented) { e.preventDefault(); closeEditor() } }} />

<section class="contacts">
  <aside class="c-side">
    <div class="c-side-head">
      <h2>Address Books</h2>
      <button class="add-c" onclick={openCreate} disabled={!books.length || (busy && !showEditor)}>+ New contact</button>
    </div>
    <div class="c-list">
      {#each books as book (book.uri)}
        <button class="c-item" class:active={currentBook?.uri === book.uri} onclick={() => { currentBook = book; loadContacts(q) }}>
          <span class="c-ico"><Icon name="contacts" /></span>
          <span class="c-name">{book.name}</span>
        </button>
      {/each}
      {#if books.length === 0 && configured && !err}<p class="empty">No address books found on the server.</p>{/if}
    </div>
    <div class="c-import">
      <label class="import-btn">
        Import .vcf
        <input type="file" accept=".vcf,text/vcard" onchange={importVcf} disabled={busy || !currentBook} />
      </label>
      <button type="button" class="export-btn" onclick={exportVcf} disabled={busy || !currentBook}>Export .vcf</button>
      <button type="button" class="export-btn" onclick={() => { merging = true }} disabled={busy || !currentBook || offlineCopy}>Find duplicates</button>
    </div>
  </aside>

  <div class="c-main">
    {#if !configured}
      <div class="not-configured" data-testid="dav-not-configured">
        <h3>Contacts are not set up</h3>
        <p>This account has no CardDAV server. Add a CalDAV/CardDAV URL to the account in <b>Settings → Account</b> to see and edit your contacts here.</p>
      </div>
    {:else}
    <header class="c-top">
      <input class="search" type="search" placeholder="Search contacts" bind:value={q} oninput={onSearch} data-search-input />
    </header>
    {#if offlineCopy}<p class="offline-copy" role="status">Offline — showing the copy on this computer</p>{/if}

    {#if err}
      <div class="c-err" role="alert"><span>{err}</span><button onclick={reload} disabled={loading}>Retry</button></div>
    {/if}

    <div class="c-body">
      {#if loading}
        <p class="hint">Loading…</p>
      {:else if contacts.length === 0}
        <p class="hint">{shownSearch ? `No contacts match "${shownSearch}".` : 'No contacts here yet. Add one or import a .vcf file.'}</p>
      {:else}
        {#each contacts as c (c.uid)}
          {@const name = c.name || c.displayName || (c.emails && c.emails[0]) || '(unnamed)'}
          {@const photo = c.vcf ? cardExtras(c.vcf).photo : ''}
          <div class="row" class:sel={selectedUid === c.uid}>
            <button type="button" class="row-open" disabled={busy} onclick={() => openEdit(c)} aria-label={`Edit contact ${name}`}>
            {#if photo}<img class="av" src={photo} alt="" />{:else}<span class="av" class:unknown={!(c.emails || c.email)}>{initial(name) || '?'}</span>{/if}
            <div class="meta">
              <div class="nm">{name}</div>
              <div class="d1">{(c.emails && c.emails[0]) || c.email || ''}</div>
              <div class="d2">{(c.phones && c.phones[0]) || c.phone || ''}</div>
              {#if c.website}<div class="d3">{c.website}</div>{/if}
              {#if c.address}<div class="d3">{c.address}</div>{/if}
              {#if c.notes}<div class="d3 d-notes" title={c.notes}>{c.notes}</div>{/if}
            </div>
            </button>
            {#if addressesOf(c).length}
              <button class="del" onclick={() => { mailOf = { name, addresses: addressesOf(c) } }} title="All mail with this contact" aria-label={`All mail with ${name}`}><Icon name="search" /></button>
            {/if}
            <button class="del" disabled={busy} onclick={(e) => { e.stopPropagation(); deleteContact(c) }} title="Delete contact" aria-label={`Delete contact ${c.name || c.uid}`}><Icon name="trash" /></button>
          </div>
        {/each}
      {/if}
    </div>
    {/if}
  </div>

  {#if mailOf}
    <ContactMail name={mailOf.name} addresses={mailOf.addresses} onClose={() => { mailOf = null }} onOpen={onOpenMail} />
  {/if}

  {#if merging && currentBook}
    <MergeContacts book={currentBook.uri} onClose={() => { merging = false }} onChanged={() => loadContacts(q)} />
  {/if}

  {#if showEditor}
    <Dialog label={editingUid ? 'Edit contact' : 'New contact'} showTitle={false} onClose={closeEditor}>
      <form class="editor" onsubmit={saveContact} novalidate aria-busy={busy}>
        <h4>{editingUid ? 'Edit contact' : 'New contact'}</h4>
        <label>
          <span>{editingUid ? 'Address book' : 'Create in'}</span>
          <select bind:value={fBookUri} disabled={busy || editingUid !== null}>
            {#each books as b (b.uri)}
              <option value={b.uri}>{b.name}</option>
            {/each}
          </select>
        </label>
        <label><span>Name</span><input disabled={busy} type="text" bind:value={fName} {@attach focusName} placeholder="Jane Appleseed" /></label>
        {#each fEmails as row, i (i)}
          <div class="value-row">
            <label><span>{i ? `Email ${i + 1}` : 'Email'}</span><input disabled={busy} type="email" bind:value={row.value} placeholder="jane@example.com" /></label>
            {#if fEmails.length > 1}<button type="button" class="ghost-small" disabled={busy} aria-label={`Remove address ${i + 1}`} onclick={() => fEmails.splice(i, 1)}><Icon name="close" /></button>{/if}
          </div>
        {/each}
        <button type="button" class="add-row" disabled={busy} onclick={() => fEmails.push({ value: '' })}>Add email</button>
        {#each fPhones as row, i (i)}
          <div class="value-row">
            <label><span>{i ? `Phone ${i + 1}` : 'Phone'}</span><input disabled={busy} type="tel" bind:value={row.value} placeholder="+1 555 0100" /></label>
            {#if fPhones.length > 1}<button type="button" class="ghost-small" disabled={busy} aria-label={`Remove number ${i + 1}`} onclick={() => fPhones.splice(i, 1)}><Icon name="close" /></button>{/if}
          </div>
        {/each}
        <button type="button" class="add-row" disabled={busy} onclick={() => fPhones.push({ value: '' })}>Add phone</button>
        <label><span>Birthday</span><input disabled={busy} type="date" bind:value={fBirthday} /></label>
        <div class="photo-row">
          {#if fPhoto}<img class="photo" src={fPhoto} alt="Contact" />{/if}
          <label><span>Photo</span><input type="file" accept="image/*" disabled={busy || converting} onchange={choosePhoto} /></label>
          {#if fPhoto}<button type="button" class="add-row" disabled={busy || converting} onclick={() => { fPhoto = ''; photoChanged = initialPhoto !== '' }}>Remove photo</button>{/if}
        </div>
        <label><span>Organization</span><input disabled={busy} type="text" bind:value={fOrg} /></label>
        <label><span>Notes</span><textarea disabled={busy} bind:value={fNotes} rows="2" placeholder="Notes about this contact"></textarea></label>
        <label><span>Website</span><input disabled={busy} type="url" bind:value={fWebsite} placeholder="https://example.com" /></label>
        <label><span>Street</span><input disabled={busy} type="text" bind:value={fStreet} placeholder="Street number and name" /></label>
        <label><span>City</span><input disabled={busy} type="text" bind:value={fCity} placeholder="City" /></label>
        <label><span>State</span><input disabled={busy} type="text" bind:value={fRegion} placeholder="State/Province" /></label>
        <label><span>ZIP / Postal code</span><input disabled={busy} type="text" bind:value={fZip} placeholder="12345" /></label>
        <div class="actions">
          {#if editingUid}<button type="button" class="danger" disabled={busy} onclick={() => editingContact && deleteContact(editingContact)}>Delete</button>{/if}
          <span class="spacer"></span>
          <button type="button" class="ghost" disabled={busy} onclick={closeEditor}>Cancel</button>
          <button type="submit" class="primary" disabled={busy || converting}>{editingUid ? 'Save changes' : 'Create'}</button>
        </div>
      </form>
    </Dialog>
  {/if}
</section>

<style>
  .contacts { display: flex; flex: 1; overflow: hidden; height: 100%; }
  .c-side { width: 220px; background: var(--color-sidebar); border-right: 1px solid var(--color-border); display: flex; flex-direction: column; }
  .c-side-head { padding: 12px 12px 8px; display: flex; flex-direction: column; gap: 8px; }
  .c-side-head h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.6px; color: var(--color-text-secondary); margin: 0 0 4px; font-weight: 700; }
  .add-c { background: var(--color-accent); color: var(--color-on-accent); border: none; padding: 7px 12px; border-radius: var(--radius-sm); font-weight: 600; font-size: 12px; cursor: pointer; }
  .add-c:hover { background: var(--color-accent-hover); }
  .c-list { flex: 1; overflow-y: auto; padding: 4px 8px; }
  .c-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 7px 8px; border: none; background: transparent; color: var(--color-text); border-radius: 6px; font-size: 13px; cursor: pointer; text-align: left; margin-bottom: 2px; }
  .c-item:hover { background: var(--color-hover); }
  .c-item.active { background: var(--color-selected); font-weight: 500; }
  .c-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .empty { font-size: 12px; color: var(--color-text-secondary); padding: 8px; }
  .c-import { padding: 10px; border-top: 1px solid var(--color-border); }
  .export-btn { display: block; width: 100%; margin-top: 6px; padding: 7px 10px; border: 1px solid var(--color-border); border-radius: 6px; background: transparent; font-size: 12px; font-weight: 500; text-align: left; color: var(--color-text-secondary); cursor: pointer; }
  .export-btn:hover:not(:disabled) { border-color: var(--color-accent); color: var(--color-accent); }
  .export-btn:disabled { opacity: 0.4; cursor: default; }
  .import-btn { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border: 1px dashed var(--color-border); border-radius: 6px; font-size: 12px; color: var(--color-text-secondary); cursor: pointer; font-weight: 500; }
  .import-btn:hover { border-color: var(--color-accent); color: var(--color-accent); }
  .import-btn { position: relative; }
  .import-btn:focus-within { outline: 2px solid var(--color-accent); outline-offset: 1px; }
  .import-btn input { position: absolute; width: 1px; height: 1px; opacity: 0; }

  .c-main { flex: 1; overflow: hidden; display: flex; flex-direction: column; background: var(--color-bg); }
  .offline-copy { margin: 0; padding: 6px 16px; font-size: 12px; text-align: center; color: var(--color-text-secondary, #666); background: var(--color-bg-secondary, #f3f3f3); border-bottom: 1px solid var(--color-border, #ddd); }
  .c-top { padding: 12px 16px; border-bottom: 1px solid var(--color-border); }
  .search { width: 100%; max-width: 420px; padding: 8px 14px; border: 1px solid var(--color-border); border-radius: 999px; font-size: 13px; background: var(--color-bg-secondary); color: var(--color-text); }
  .search:focus { outline: none; border-color: var(--color-accent); }
  .c-err { background: var(--danger-bg); color: var(--color-danger); padding: 10px 18px; font-size: 13px; display: flex; gap: 12px; align-items: center; justify-content: space-between; }
  .c-err button { background: var(--color-danger); color: var(--color-on-danger); border: none; padding: 5px 10px; border-radius: 4px; font-size: 12px; }
  .c-body { flex: 1; overflow-y: auto; padding: 6px; }
  .hint { text-align: center; color: var(--color-text-secondary); font-size: 13px; padding: 40px 16px; }
  .row { display: flex; align-items: center; gap: 12px; padding: 8px 10px; border-radius: 8px; cursor: pointer; }
  .row:hover { background: var(--color-hover); }
  .row.sel { background: var(--color-selected); }
  .row-open { flex: 1; min-width: 0; display: flex; align-items: center; gap: 12px; padding: 0; border: none; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
  .av { object-fit: cover; width: 38px; height: 38px; border-radius: 50%; background: var(--color-accent); color: var(--color-on-accent); display: flex; align-items: center; justify-content: center; font-size: 14px; font-weight: 600; flex: 0 0 auto; }
  .av.unknown { background: var(--color-border); color: var(--color-text-secondary); }
  .meta { flex: 1; min-width: 0; }
  .nm { font-size: 14px; font-weight: 500; color: var(--color-text); }
  .d1, .d2 { font-size: 12px; color: var(--color-text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .d3 { font-size: 11px; color: var(--color-text-secondary); opacity: 0.7; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .del { display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; background: transparent; border: none; color: var(--color-text); cursor: pointer; padding: 0; border-radius: var(--radius-sm); opacity: 0.7; }
  .del:hover { opacity: 1; background: var(--color-hover); }

  .value-row { display: flex; align-items: flex-end; gap: 6px; }
  .value-row label, .photo-row label { flex: 1; min-width: 0; }
  .ghost-small { margin-bottom: 10px; width: 34px; height: 34px; display: inline-flex; align-items: center; justify-content: center; border: none; background: transparent; color: var(--color-text); border-radius: 6px; cursor: pointer; }
  .add-row { margin: -4px 0 10px; padding: 0; border: none; background: transparent; color: var(--color-accent); font: inherit; font-size: 12px; cursor: pointer; }
  .photo-row { display: flex; align-items: center; gap: 10px; }
  .photo { width: 56px; height: 56px; border-radius: 50%; object-fit: cover; }
  .editor h4 { font-size: 15px; font-weight: 700; margin: 0 0 12px; }
  .editor label { display: block; margin-bottom: 10px; font-size: 12px; color: var(--color-text-secondary); font-weight: 600; }
  .editor input, .editor textarea, .editor select { display: block; width: 100%; box-sizing: border-box; margin-top: 4px; padding: 8px 10px; border: 1px solid var(--color-border); border-radius: 6px; font-size: 13px; background: var(--color-bg); color: var(--color-text); font-family: inherit; }
  .editor select:focus { outline: none; border-color: var(--color-accent); }
  .editor select:disabled { opacity: 0.6; cursor: not-allowed; }
  .editor textarea { resize: vertical; min-height: 50px; }
  .editor input:focus, .editor textarea:focus { outline: none; border-color: var(--color-accent); }
  .actions { display: flex; gap: 8px; margin-top: 6px; }
  .actions .spacer { flex: 1; }
  .actions button { padding: 8px 14px; border-radius: 6px; font-size: 13px; font-weight: 500; cursor: pointer; border: 1px solid var(--color-border); background: var(--color-bg-secondary); color: var(--color-text); }
  .actions .primary { background: var(--color-accent); color: var(--color-on-accent); border-color: var(--color-accent); }
  .actions .primary:hover { background: var(--color-accent-hover); }
  .actions .danger { background: transparent; color: var(--color-danger); border-color: var(--color-danger); }
  .actions .ghost { background: transparent; }
</style>
