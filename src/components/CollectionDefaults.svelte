<script lang="ts">
  import { onMount, onDestroy } from 'svelte'
  import { CalendarAPI, ContactsAPI, DefaultsAPI, type CollectionDefaults } from '../api'

  type Collection = { uri: string, name: string }

  let { email }: { email: string } = $props()

  let calendars = $state<Collection[]>([])
  let books = $state<Collection[]>([])
  let configured = $state(true)
  let current = $state<CollectionDefaults>({ calendar: '', addressBook: '' })
  let loading = $state(true)
  let error = $state('')
  let saved = $state('')
  let gone = false

  const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

  onMount(async () => {
    try {
      const [cals, ab, defaults] = await Promise.all([CalendarAPI.calendars(email), ContactsAPI.addressBooks(email), DefaultsAPI.get(email)])
      if (gone) return
      configured = cals.configured || ab.configured
      calendars = cals.calendars
      books = ab.addressBooks
      current = defaults
    } catch (e) {
      if (!gone) error = `Calendars and address books could not be loaded: ${message(e)}`
    } finally {
      if (!gone) loading = false
    }
  })
  onDestroy(() => { gone = true })

  async function choose(name: keyof CollectionDefaults, e: Event) {
    const select = e.currentTarget as HTMLSelectElement
    const before = current[name]
    error = ''
    saved = ''
    try {
      const next = await DefaultsAPI.set({ [name]: select.value }, email)
      if (gone) return
      current = { calendar: next.calendar, addressBook: next.addressBook }
      saved = name === 'calendar' ? 'Default calendar saved.' : 'Default address book saved.'
    } catch (err) {
      if (gone) return
      select.value = before
      error = `Not saved: ${message(err)}`
    }
  }

  const missing = (list: Collection[], uri: string) => !!uri && !list.some((c) => c.uri === uri)
</script>

<div class="form-section">
  <h3>Calendar &amp; Contacts</h3>
  {#if loading}
    <p class="hint" role="status">Loading calendars and address books…</p>
  {:else if !configured}
    <p class="hint">Set up CalDAV/CardDAV for this account to choose a default calendar and address book.</p>
  {:else}
    <div class="form-group">
      <label for="default-calendar">Default calendar</label>
      <select id="default-calendar" value={current.calendar} onchange={(e) => choose('calendar', e)}>
        <option value="">First in the list</option>
        {#each calendars as c (c.uri)}<option value={c.uri}>{c.name || c.uri}</option>{/each}
        {#if missing(calendars, current.calendar)}<option value={current.calendar}>(missing)</option>{/if}
      </select>
      <p class="hint">New events, imported files and invitations from mail go here.</p>
    </div>
    <div class="form-group">
      <label for="default-address-book">Default address book</label>
      <select id="default-address-book" value={current.addressBook} onchange={(e) => choose('addressBook', e)}>
        <option value="">First in the list</option>
        {#each books as b (b.uri)}<option value={b.uri}>{b.name || b.uri}</option>{/each}
        {#if missing(books, current.addressBook)}<option value={current.addressBook}>(missing)</option>{/if}
      </select>
      <p class="hint">Contacts opens it first, and new contacts go here.</p>
    </div>
  {/if}
  {#if error}<p class="problem" role="alert">{error}</p>{/if}
  {#if saved}<p class="hint" role="status">{saved}</p>{/if}
</div>

<style>
  .form-section {
    margin: 0 0 16px;
    padding: 16px 18px 18px;
    border: 1px solid var(--color-border);
    border-radius: var(--card-radius, 12px);
    background: var(--card-bg-color, var(--color-bg));
  }
  .form-section > :last-child { margin-bottom: 0; }
  .form-section h3 { font-size: 14px; font-weight: 600; color: var(--color-text); margin-bottom: 12px; }
  .form-group { margin-bottom: 16px; }
  .form-group label { display: block; font-size: 13px; font-weight: 500; color: var(--color-text-secondary); margin-bottom: 6px; }
  .form-group select { width: 100%; padding: 10px 12px; border: 1px solid var(--color-border); border-radius: var(--radius-sm); font-size: 14px; color: var(--color-text); background: var(--color-bg); }
  .form-group select:focus { outline: none; border-color: var(--color-accent); }
  .hint { margin: 6px 0 0; font-size: 12px; color: var(--color-text-secondary); line-height: 1.5; }
  .problem { margin: 4px 0 0; font-size: 12px; color: var(--error-color, #c01c28); }
</style>
