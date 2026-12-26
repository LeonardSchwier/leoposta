<script lang="ts" generics="T extends CalEventLike & { summary: string, location?: string, recurring?: boolean }">
  import { agendaDays, fmtISODate, icsToLocalParts, isAllDay, type CalEventLike } from '../lib/calendarView'

  interface Props { events: T[], loading: boolean, failed: boolean, from: Date, keyOf: (ev: T) => string, onopen: (ev: T) => void }
  let { events, loading, failed, from, keyOf, onopen }: Props = $props()

  const days = $derived(agendaDays(events, from))
  const heading = (d: Date) => d.toLocaleDateString('en-US', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  function when(ev: T, dateStr: string): string {
    if (isAllDay(ev)) return 'All day'
    const s = icsToLocalParts(ev.start)
    const e = icsToLocalParts(ev.end || ev.start)
    const from = s.date < dateStr ? '00:00' : s.time
    const to = e.date > dateStr ? '24:00' : e.time
    return from === to ? from : `${from} – ${to}`
  }
</script>

<div class="agenda" data-testid="agenda-view">
  {#each days as day (day.dateStr)}
    <section data-date={day.dateStr}>
      <h4 class:today={day.dateStr === fmtISODate(new Date())}>{heading(day.date)}</h4>
      <ul>
        {#each day.events as ev (keyOf(ev))}
          <li>
            <button type="button" class="row" onclick={() => onopen(ev)}>
              <span class="when">{when(ev, day.dateStr)}</span>
              <span class="what">{ev.summary || '(untitled)'}{#if ev.recurring}{' '}↻{/if}</span>
              {#if ev.location}<span class="where">{ev.location}</span>{/if}
            </button>
          </li>
        {/each}
      </ul>
    </section>
  {:else}
    {#if !failed}<p class="none">{loading ? 'Loading…' : 'No events in these 30 days.'}</p>{/if}
  {/each}
</div>

<style>
  .agenda { flex: 1; min-height: 0; overflow-y: auto; padding: 8px 18px 18px; }
  h4 { font-size: 13px; font-weight: 700; margin: 14px 0 6px; }
  h4.today { color: var(--color-accent); }
  ul { list-style: none; margin: 0; padding: 0; }
  .row { display: flex; gap: 12px; width: 100%; padding: 8px 10px; border: none; border-bottom: 1px solid var(--color-border); background: transparent; color: var(--color-text); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
  .row:hover { background: var(--color-hover); }
  .when { flex: none; width: 110px; font-variant-numeric: tabular-nums; color: var(--color-text-secondary); }
  .what { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .where { color: var(--color-text-secondary); max-width: 35%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .none { color: var(--color-text-secondary); text-align: center; margin-top: 40px; font-size: 13px; }
</style>
