<script lang="ts">
  import { onMount, onDestroy } from 'svelte'
  import Icon from './Icon.svelte'
  import { ApiError, CalendarAPI, DefaultsAPI } from '../api'
  import { remindersChanged } from '../lib/reminders'
  import { preferences } from '../lib/preferences'
  import { localeFor } from '../lib/dateFormat'
  import { formatWhen, pickCollection } from '../lib/invitation'
  import type { FoundEvent } from '../lib/mailEvents'

  let { events, account = '' }: { events: FoundEvent[], account?: string } = $props()

  let calendar = $state('')
  let calendarName = $state('')
  let failure = $state('')
  let busy = $state('')
  let notes = $state<Record<string, { text: string, failed: boolean, done: boolean }>>({})
  let gone = false

  const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

  onMount(async () => {
    try {
      const [cals, defaults] = await Promise.all([
        CalendarAPI.calendars(account),
        DefaultsAPI.get(account).catch(() => ({ calendar: '', addressBook: '' }))
      ])
      if (gone || !cals.configured) return
      calendar = pickCollection(cals.calendars, defaults.calendar)
      calendarName = cals.calendars.find((c) => c.uri === calendar)?.name || ''
      if (cals.failed) failure = 'The calendar could not be reached.'
    } catch (e) {
      if (!gone) failure = `The calendar could not be reached: ${message(e)}`
    }
  })
  onDestroy(() => { gone = true })

  async function add(event: FoundEvent) {
    if (busy) return
    busy = event.uid
    delete notes[event.uid]
    try {
      const saved = await CalendarAPI.createEvent(calendar, event.ics, event.uid, account)
      if (gone) return
      remindersChanged.update((n) => n + 1)
      const where = calendarName ? `Saved in ${calendarName}.` : 'Saved in your calendar.'
      notes[event.uid] = { text: saved.queued ? 'Saved offline. It is sent when the server is back.' : where, failed: false, done: true }
    } catch (e) {
      if (gone) return
      const present = e instanceof ApiError && e.status === 409
      notes[event.uid] = { text: message(e), failed: !present, done: present }
    } finally {
      if (!gone) busy = ''
    }
  }
</script>

{#if calendar || failure}
  <section class="found" aria-label="Found in this message">
    {#if failure}<p class="found-error" role="alert">{failure}</p>{/if}
    {#if calendar}
      {#each events as event (event.uid)}
        {@const note = notes[event.uid]}
        <div class="found-event" data-testid="found-event">
          <div class="found-icon"><Icon name="calendar" size={20} /></div>
          <div class="found-main">
            <h3 class="found-title"><bdi>{event.title}</bdi></h3>
            <p class="found-when">{formatWhen(event, localeFor($preferences.dateLocale))}{#if event.location}{' '}· <bdi>{event.location}</bdi>{/if}</p>
            {#if event.context}<p class="found-meta">Found in the text: <q><bdi>{event.context}</bdi></q></p>{/if}
            {#if note}<p class={note.failed ? 'found-error' : 'found-meta'} role={note.failed ? 'alert' : 'status'}>{note.text}</p>{/if}
          </div>
          {#if !note?.done}
            <button type="button" class="found-add" disabled={!!busy} aria-label={`Add ${event.title} to Calendar`} onclick={() => add(event)}>Add to Calendar</button>
          {/if}
        </div>
      {/each}
    {/if}
  </section>
{/if}

<style>
  .found { display: flex; flex-direction: column; gap: 10px; margin: 0 0 12px; padding: 12px 14px; border-radius: 12px; background: var(--card-bg-color, rgba(128,128,128,.08)); border: 1px solid var(--color-border, rgba(128,128,128,.2)); }
  .found-event { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
  .found-icon { flex: none; color: var(--color-accent); align-self: flex-start; padding-top: 2px; }
  .found-main { flex: 1 1 200px; min-width: 0; display: flex; flex-direction: column; gap: 4px; overflow-wrap: anywhere; }
  .found-title { margin: 0; font-size: 14px; font-weight: 700; color: var(--color-text); }
  .found-when { margin: 0; font-size: 13px; color: var(--color-text); }
  .found-meta { margin: 0; font-size: 12px; color: var(--color-text-secondary); }
  .found-error { margin: 0; font-size: 12px; color: var(--error-color, #c01c28); }
  .found-add { min-height: 30px; padding: 0 14px; border: 1px solid var(--color-border, rgba(128,128,128,.3)); border-radius: 8px; background: var(--button-bg-color, rgba(128,128,128,.1)); color: var(--color-text); font: inherit; font-size: 13px; cursor: pointer; }
  .found-add:disabled { opacity: .6; cursor: default; }
  .found-add:not(:disabled):hover { filter: brightness(.95); }
</style>
