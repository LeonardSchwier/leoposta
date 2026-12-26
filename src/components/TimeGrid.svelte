<script lang="ts" generics="T extends CalEventLike & { summary: string, recurring?: boolean }">
  import { fmtISODate, isAllDay, timeLabel, timedBlocks, type CalEventLike } from '../lib/calendarView'

  interface Props {
    days: Date[]
    eventsFor: (dateStr: string) => T[]
    keyOf: (ev: T) => string
    selected: string | null
    onopen: (ev: T) => void
    ondelete: (ev: T) => void
    oncreate: (dateStr: string, time?: string) => void
  }
  let { days, eventsFor, keyOf, selected, onopen, ondelete, oncreate }: Props = $props()

  const HOUR_PX = 48
  const FIRST_HOUR = 7
  const hours = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`)
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

  function toMorning(node: HTMLElement) { node.scrollTop = FIRST_HOUR * HOUR_PX }

  function createAt(e: MouseEvent, dateStr: string) {
    e.stopPropagation()
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const hour = Math.min(23, Math.max(0, Math.floor((e.clientY - box.top) / HOUR_PX)))
    oncreate(dateStr, hours[hour])
  }
</script>

{#snippet chip(ev: T, style: string, timed: boolean)}
  <button
    class="chip"
    class:timed
    class:sel={selected === keyOf(ev)}
    {style}
    title={ev.summary}
    onclick={(e) => { e.stopPropagation(); onopen(ev) }}
    oncontextmenu={(e) => { e.preventDefault(); e.stopPropagation(); ondelete(ev) }}
  >
    {#if timeLabel(ev)}<span class="chip-time">{timeLabel(ev)}</span>{/if}{ev.summary || '(untitled)'}{#if ev.recurring}{' '}↻{/if}
  </button>
{/snippet}

<div class="grid week" style:--days={days.length} style:--hour="{HOUR_PX}px" {@attach toMorning}>
  <div class="corner"></div>
  <div class="hours" aria-hidden="true">
    {#each hours as h (h)}<div class="hour">{h}</div>{/each}
  </div>
  {#each days as date, i (fmtISODate(date))}
    {@const dateStr = fmtISODate(date)}
    {@const all = eventsFor(dateStr)}
    <div class="cell" role="presentation" class:today={dateStr === fmtISODate(new Date())} data-date={dateStr} style:grid-column={i + 2} onclick={() => oncreate(dateStr)}>
      <div class="cell-head">
        <span class="wd">{names[date.getDay()]}</span>
        <button type="button" class="daynum" aria-label={`New event on ${dateStr}`} onclick={(e) => { e.stopPropagation(); oncreate(dateStr) }}>{date.getDate()}</button>
      </div>
      <div class="all-day">
        {#each all.filter(isAllDay) as ev (keyOf(ev))}{@render chip(ev, '', false)}{/each}
      </div>
      <div class="timeline" role="presentation" onclick={(e) => createAt(e, dateStr)}>
        {#each timedBlocks(all, dateStr) as b (keyOf(b.ev))}
          {@render chip(b.ev, `top:${b.top / 60 * HOUR_PX}px;height:${b.height / 60 * HOUR_PX - 1}px;left:${b.lane / b.lanes * 100}%;width:calc(${100 / b.lanes}% - ${b.lane === b.lanes - 1 ? 10 : 1}px)`, true)}
        {/each}
      </div>
    </div>
  {/each}
</div>

<style>
  .grid { flex: 1; min-height: 0; overflow-y: auto; display: grid; grid-template-columns: 48px repeat(var(--days, 7), minmax(0, 1fr)); grid-template-rows: 30px auto calc(24 * var(--hour, 48px)); align-content: start; scroll-padding-top: 124px; }
  .corner { grid-column: 1; grid-row: 1 / span 2; position: sticky; top: 0; z-index: 3; background: var(--color-bg); border-bottom: 1px solid var(--color-border); height: 100%; }
  .hours { grid-column: 1; grid-row: 3; font-size: 10px; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
  .hour { height: var(--hour, 48px); padding: 2px 6px 0 0; text-align: right; box-sizing: border-box; border-top: 1px solid var(--color-border); }
  .cell { grid-row: 1 / span 3; display: grid; grid-template-rows: subgrid; border-left: 1px solid var(--color-border); min-width: 0; cursor: pointer; }
  .cell-head { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; justify-content: center; gap: 4px; background: var(--color-bg); }
  .wd { font-size: 11px; font-weight: 600; color: var(--color-text-secondary); text-transform: uppercase; }
  .daynum { font: inherit; font-size: 12px; font-weight: 600; color: var(--color-text); padding: 2px 6px; border-radius: 5px; border: none; background: transparent; cursor: pointer; }
  .cell.today .daynum { background: var(--color-accent); color: var(--color-on-accent); }
  .all-day .chip { flex: none; }
  .all-day { position: sticky; top: 30px; z-index: 2; display: flex; flex-direction: column; gap: 2px; padding: 2px; min-height: 4px; max-height: 92px; overflow-y: auto; background: var(--color-bg); border-bottom: 1px solid var(--color-border); }
  .timeline { position: relative; background: repeating-linear-gradient(to bottom, var(--color-border) 0 1px, transparent 1px var(--hour, 48px)); }
  .chip { text-align: left; font-size: 11px; border: none; background: var(--color-selected); color: var(--color-text); padding: 3px 5px; border-radius: 4px; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chip.timed { position: absolute; box-sizing: border-box; white-space: normal; border-left: 3px solid var(--color-accent); display: flex; flex-direction: column; align-items: stretch; justify-content: flex-start; line-height: 1.25; }
  .chip:hover { background: var(--color-accent); color: var(--color-on-accent); }
  .chip.sel { outline: 2px solid var(--color-accent); }
  .chip-time { font-variant-numeric: tabular-nums; opacity: .75; margin-right: 3px; }
</style>
