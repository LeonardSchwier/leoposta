<script lang="ts" generics="T extends CalEventLike & { summary: string, recurring?: boolean, readOnly?: boolean }">
  import { eventRange, fmtISODate, isAllDay, timeLabel, timedBlocks, type CalEventLike } from '../lib/calendarView'
  import { dayDiff, snapMinutes, DRAG_THRESHOLD_PX, type Shift } from '../lib/dragEvent'

  interface Props {
    days: Date[]
    eventsFor: (dateStr: string) => T[]
    keyOf: (ev: T) => string
    selected: string | null
    onopen: (ev: T) => void
    ondelete: (ev: T) => void
    oncreate: (dateStr: string, time?: string) => void
    onshift: (ev: T, shift: Shift) => void
    creatable: boolean
  }
  let { days, eventsFor, keyOf, selected, onopen, ondelete, oncreate, onshift, creatable }: Props = $props()

  const HOUR_PX = 48
  const FIRST_HOUR = 7
  const hours = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`)
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

  function toMorning(node: HTMLElement) { node.scrollTop = FIRST_HOUR * HOUR_PX }

  interface Drag { key: string, mode: Shift['mode'], x: number, y: number, scroll: number, from: string, over: string | null, minutes: number, top: number, height: number, moving: boolean }
  let drag = $state<Drag | null>(null)
  let dragged = false

  let grid = $state<HTMLElement>()

  function dragStart(e: PointerEvent, ev: T, dateStr: string, block: { top: number, height: number }) {
    drag = null
    if (ev.readOnly || e.button !== 0 || e.pointerType !== 'mouse') return
    const chip = e.currentTarget as HTMLElement
    const resize = !!(e.target as HTMLElement).closest('.resize')
    chip.setPointerCapture(e.pointerId)
    drag = { key: keyOf(ev), mode: resize ? 'resize' : 'move', x: e.clientX, y: e.clientY, scroll: grid?.scrollTop ?? 0, from: dateStr, over: dateStr, minutes: 0, top: block.top, height: block.height, moving: false }
  }

  function dragMove(e: PointerEvent) {
    if (!drag) return
    if (e.type === 'pointermove' && !(e.buttons & 1)) { drag = null; return }
    if (!drag.moving && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < DRAG_THRESHOLD_PX) return
    drag.moving = true
    const minutes = snapMinutes(e.clientY - drag.y + (grid?.scrollTop ?? 0) - drag.scroll, HOUR_PX)
    drag.minutes = drag.mode === 'move' ? Math.min(1440 - 15 - drag.top, Math.max(-drag.top, minutes)) : minutes
    const column = document.elementsFromPoint(e.clientX, e.clientY).map((n) => n.closest<HTMLElement>('.cell[data-date]')).find((n) => !!n)
    drag.over = column && drag.mode === 'resize' ? drag.from : column?.dataset.date ?? null
  }

  function dragEnd(e: PointerEvent, ev: T) {
    dragMove(e)
    const d = drag
    drag = null
    if (!d?.moving || d.key !== keyOf(ev)) return
    dragged = true
    if (!d.over) return
    onshift(ev, { days: dayDiff(d.from, d.over), minutes: d.minutes, mode: d.mode })
  }

  function open(ev: T) {
    if (!dragged) onopen(ev)
    dragged = false
  }

  const endsOn = (ev: T, dateStr: string) => {
    const r = eventRange(ev)
    return !!r && fmtISODate(new Date(r.end.getTime() - 1)) <= dateStr
  }

  const clock = (minutes: number) => { const m = ((minutes % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` }

  function createAt(e: MouseEvent, dateStr: string) {
    e.stopPropagation()
    if (dragged) return
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const hour = Math.min(23, Math.max(0, Math.floor((e.clientY - box.top) / HOUR_PX)))
    oncreate(dateStr, hours[hour])
  }
</script>

{#snippet chip(ev: T, style: string, dateStr: string, block: { top: number, height: number } | null)}
  <button
    class="chip"
    class:timed={!!block}
    class:dragging={!!block && drag?.moving && drag.key === keyOf(ev)}
    class:sel={selected === keyOf(ev)}
    {style}
    title={ev.summary}
    onclick={(e) => { e.stopPropagation(); open(ev) }}
    onpointerdown={(e) => { if (block) dragStart(e, ev, dateStr, block) }}
    onpointermove={dragMove}
    onpointerup={(e) => dragEnd(e, ev)}
    onlostpointercapture={() => { drag = null }}
    onpointercancel={() => { drag = null }}
    oncontextmenu={(e) => { e.preventDefault(); e.stopPropagation(); if (!ev.readOnly) ondelete(ev) }}
  >
    {#if timeLabel(ev)}<span class="chip-time">{timeLabel(ev)}</span>{/if}{ev.summary || '(untitled)'}{#if ev.recurring}{' '}↻{/if}
    {#if block && !ev.readOnly && endsOn(ev, dateStr)}<span class="resize" aria-hidden="true"></span>{/if}
  </button>
{/snippet}

<svelte:window onkeydown={(e) => { if (e.key === 'Escape' && drag) { e.preventDefault(); dragged = drag.moving; drag = null } }} />

<div class="grid week" role="presentation" bind:this={grid} onpointerdowncapture={() => { dragged = false }} style:--days={days.length} style:--hour="{HOUR_PX}px" {@attach toMorning}>
  <div class="corner"></div>
  <div class="hours" aria-hidden="true">
    {#each hours as h (h)}<div class="hour">{h}</div>{/each}
  </div>
  {#each days as date, i (fmtISODate(date))}
    {@const dateStr = fmtISODate(date)}
    {@const all = eventsFor(dateStr)}
    <div class="cell" role="presentation" class:today={dateStr === fmtISODate(new Date())} data-date={dateStr} style:grid-column={i + 2} onclick={() => { if (!dragged) oncreate(dateStr) }}>
      <div class="cell-head">
        <span class="wd">{names[date.getDay()]}</span>
        <button type="button" class="daynum" disabled={!creatable} aria-label={`New event on ${dateStr}`} onclick={(e) => { e.stopPropagation(); oncreate(dateStr) }}>{date.getDate()}</button>
      </div>
      <div class="all-day">
        {#each all.filter(isAllDay) as ev (keyOf(ev))}{@render chip(ev, '', dateStr, null)}{/each}
      </div>
      <div class="timeline" role="presentation" onclick={(e) => createAt(e, dateStr)}>
        {#each timedBlocks(all, dateStr) as b (keyOf(b.ev))}
          {@render chip(b.ev, `top:${b.top / 60 * HOUR_PX}px;height:${b.height / 60 * HOUR_PX - 1}px;left:${b.lane / b.lanes * 100}%;width:calc(${100 / b.lanes}% - ${b.lane === b.lanes - 1 ? 10 : 1}px)`, dateStr, b)}
        {/each}
        {#if drag?.moving && drag.over === dateStr}
          {@const top = drag.mode === 'move' ? drag.top + drag.minutes : drag.top}
          {@const height = drag.mode === 'move' ? drag.height : Math.max(15, drag.height + drag.minutes)}
          <div class="ghost" data-testid="drag-ghost" style="top:{top / 60 * HOUR_PX}px;height:{height / 60 * HOUR_PX}px">{clock(top)}</div>
        {/if}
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
  .chip.timed { user-select: none; -webkit-user-select: none; }
  .chip.dragging { opacity: 0.45; }
  .resize { position: absolute; left: 0; right: 0; bottom: 0; height: 6px; cursor: ns-resize; }
  .ghost { position: absolute; left: 0; right: 2px; box-sizing: border-box; pointer-events: none; border: 2px dashed var(--color-accent); border-radius: 4px; font-size: 11px; padding: 1px 4px; z-index: 1; }
  .chip:hover { background: var(--color-accent); color: var(--color-on-accent); }
  .chip.sel { outline: 2px solid var(--color-accent); }
  .chip-time { font-variant-numeric: tabular-nums; opacity: .75; margin-right: 3px; }
</style>
