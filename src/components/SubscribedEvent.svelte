<script lang="ts">
  import Dialog from './Dialog.svelte'
  import JoinMeeting from './JoinMeeting.svelte'
  import type { Meeting } from '../lib/meeting'
  import { eventRange, fmtISODate, isAllDay } from '../lib/calendarView'

  interface Props {
    event: { summary: string, start: string, end?: string, allDay?: boolean, location?: string, description?: string, meeting?: Meeting }
    calendar: string
    onclose: () => void
  }
  let { event, calendar, onclose }: Props = $props()

  const day = (d: Date) => d.toLocaleDateString('en-US', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const moment = (d: Date) => `${day(d)}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const when = $derived.by(() => {
    const r = eventRange(event)
    if (!r) return ''
    if (!isAllDay(event)) return r.end > r.start ? `${moment(r.start)} – ${moment(r.end)}` : moment(r.start)
    const last = new Date(r.end.getFullYear(), r.end.getMonth(), r.end.getDate() - 1)
    return fmtISODate(last) > fmtISODate(r.start) ? `${day(r.start)} – ${day(last)}` : day(r.start)
  })
</script>

<Dialog label={event.summary || '(untitled)'} onClose={onclose}>
  <p class="when">{when}</p>
  {#if event.location}<p>{event.location}</p>{/if}
  {#if event.meeting}<JoinMeeting meeting={event.meeting} />{/if}
  {#if event.description}<p class="text">{event.description}</p>{/if}
  <p class="note">From the subscribed calendar "{calendar}". It is read-only.</p>
</Dialog>

<style>
  p { margin: 0 0 10px; overflow-wrap: anywhere; }
  .text { white-space: pre-wrap; }
  .note { font-size: 12px; color: var(--color-text-secondary); margin: 0; }
</style>
