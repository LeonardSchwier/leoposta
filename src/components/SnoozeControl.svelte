<script lang="ts">
  import ContextMenu from './ContextMenu.svelte'
  import Dialog from './Dialog.svelte'
  import Icon from './Icon.svelte'
  import { MailAPI } from '../api'
  import { snoozePresets } from '../lib/snoozeTimes'
  import { preferences } from '../lib/preferences'
  import { formatDateTime, localeFor } from '../lib/dateFormat'
  import { focusOnMount } from './attach'

  let { messageId, folder, onSnoozed, onError }: {
    messageId: string
    folder: string
    onSnoozed: (id: string, until: string, moved: boolean, folder: string) => void
    onError: (message: string) => void
  } = $props()

  let menu = $state<{ x: number, y: number, anchor: number } | null>(null)
  let choosing = $state(false)
  let chosen = $state('')
  let problem = $state('')
  let busy = false

  const when = (d: Date) => formatDateTime(d, localeFor($preferences.dateLocale))

  async function snooze(until: Date) {
    if (busy) return
    busy = true
    const id = messageId
    const from = folder
    problem = ''
    try {
      const result = await MailAPI.snooze(id, from, until.toISOString())
      choosing = false
      onSnoozed(id, when(until), result.moved, from)
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e)
      if (choosing) problem = text
      else onError(text)
    } finally {
      busy = false
    }
  }

  const items = () => [
    ...snoozePresets(new Date()).map((p) => ({ label: `${p.label} (${when(p.until)})`, action: () => { void snooze(p.until) } })),
    { divider: true, label: '' },
    { label: 'Pick date and time…', action: () => { chosen = ''; problem = ''; choosing = true } },
  ]
  let shown = $state<ReturnType<typeof items>>([])

  function open(e: MouseEvent) {
    e.stopPropagation()
    if (menu) { menu = null; return }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    shown = items()
    menu = { x: Math.max(6, r.right - 260), y: r.bottom + 8, anchor: r.left + r.width / 2 }
  }

  function submit(e: SubmitEvent) {
    e.preventDefault()
    const until = new Date(chosen)
    if (!(until.getTime() > Date.now())) { problem = 'Choose a time in the future.'; return }
    void snooze(until)
  }
</script>

<button class="tool-btn snooze-btn" title="Snooze" aria-label="Snooze" aria-haspopup="menu" aria-expanded={menu !== null} onclick={open}><Icon name="schedule" /></button>

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} anchorX={menu.anchor} label="Snooze" items={shown} onClose={() => { menu = null }} />
{/if}

{#if choosing}
  <Dialog label="Snooze Until" onClose={() => { choosing = false }}>
    <form onsubmit={submit}>
      <label>Date and time
        <input type="datetime-local" bind:value={chosen} required {@attach focusOnMount} />
      </label>
      {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
      <div class="actions">
        <button type="button" onclick={() => { choosing = false }}>Cancel</button>
        <button type="submit" class="suggested">Snooze</button>
      </div>
    </form>
  </Dialog>
{/if}

<style>
  .snooze-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 34px;
    min-height: 34px;
    border: none;
    border-radius: var(--button-radius, 9px);
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  .snooze-btn:hover { background: var(--color-hover); }
  form, label { display: flex; flex-direction: column; gap: 8px; }
  input { min-height: 34px; padding: 0 10px; border: 1px solid var(--color-border); border-radius: var(--button-radius, 9px); background: transparent; color: inherit; font: inherit; }
  .problem { margin: 0; color: var(--color-danger); }
  .actions { display: flex; justify-content: flex-end; gap: 8px; }
  .actions button { min-height: 34px; padding: 0 16px; border: 1px solid var(--color-border); border-radius: var(--button-radius, 9px); background: transparent; color: inherit; font: inherit; cursor: pointer; }
  .actions .suggested { background: var(--color-accent); border-color: var(--color-accent); color: var(--color-on-accent); }
</style>
