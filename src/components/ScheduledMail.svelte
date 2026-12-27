<script lang="ts">
  import { formatDateTime } from '../lib/dateFormat'
  import { onMount, tick } from 'svelte'
  import { MailAPI } from '../api'
  import { openInCompose, recipientList, scheduledForEdit, takeBack } from '../lib/reopenInCompose'

  let { onClose }: { onClose: () => void } = $props()

  interface Scheduled {
    id: string
    to: string | string[] | null
    cc: string | string[] | null
    subject: string
    scheduled: string | null
    status: 'pending' | 'sent' | 'failed' | 'unknown' | string
    sentAt: string | null
    attempts: number
    lastError: string | null
    nextAttemptAt: string | null
    rejected: string[]
    attachmentCount: number
  }

  const ORDER: Record<string, number> = { unknown: 0, pending: 1, failed: 2, sent: 3 }
  let items = $state<Scheduled[]>([])
  let loaded = $state(false)
  let error = $state('')
  let busy = $state<string | null>(null)
  let panel: HTMLDivElement | undefined = $state()

  const describe = (e: unknown) => (e instanceof Error && e.message ? e.message : String(e))
  const title = (m: Scheduled) => m.subject?.trim() || '(no subject)'
  const when = (iso: string | null) => {
    const d = iso ? new Date(iso) : null
    return d ? formatDateTime(d) : ''
  }

  async function load() {
    error = ''
    try {
      const data = await MailAPI.scheduled()
      const list: Scheduled[] = Array.isArray(data?.messages) ? data.messages : []
      items = list
        .map((m, i) => ({ m, i }))
        .sort((a, b) => (ORDER[a.m.status] ?? 4) - (ORDER[b.m.status] ?? 4) || a.i - b.i)
        .map(({ m }) => m)
    } catch (e) {
      error = `The scheduled mail could not be loaded: ${describe(e)}`
    } finally {
      loaded = true
    }
  }

  async function remove(m: Scheduled, verb: 'Cancel' | 'Discard') {
    const question = verb === 'Cancel'
      ? `Cancel "${title(m)}"? It will not be sent.`
      : `Discard "${title(m)}"? It is deleted and will not be sent${m.status === 'unknown' ? ' again' : ''}.`
    if (busy || !confirm(question)) return
    busy = m.id
    error = ''
    try {
      await MailAPI.cancelScheduled(m.id)
      items = items.filter((x) => x.id !== m.id)
    } catch (e) {
      error = `"${title(m)}" could not be removed: ${describe(e)}`
    } finally {
      busy = null
      await tick()
      if (panel && !panel.contains(document.activeElement)) panel.focus()
    }
  }

  async function sendAgain(m: Scheduled) {
    if (busy || !confirm(`Send "${title(m)}" again? The recipients may get it twice.`)) return
    busy = m.id
    let problem = ''
    try {
      await MailAPI.sendScheduledNow(m.id, undefined, true)
    } catch (e) {
      problem = `"${title(m)}" was not confirmed as sent: ${describe(e)}`
    } finally {
      await load()
      if (problem) error = problem
      busy = null
      await tick()
      if (panel && !panel.contains(document.activeElement)) panel.focus()
    }
  }

  async function edit(m: Scheduled) {
    if (busy) return
    busy = m.id
    error = ''
    try {
      const full = await MailAPI.scheduledMessage(m.id)
      const waiting = m.status === 'pending'
      if (waiting) {
        const notice = await takeBack(m.id, full)
        if (notice) alert(notice)
      } else openInCompose(scheduledForEdit(full), { scheduledId: m.id })
      onClose()
    } catch (e) {
      error = `"${title(m)}" could not be opened: ${describe(e)}`
    } finally {
      busy = null
    }
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
      return
    }
    if (e.key !== 'Tab' || !panel) return
    const stops = [...panel.querySelectorAll<HTMLElement>('button:not([disabled])')]
    if (stops.length === 0) { e.preventDefault(); return }
    const first = stops[0]
    const last = stops[stops.length - 1]
    const active = document.activeElement
    if (e.shiftKey && (active === first || active === panel)) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus() }
  }

  onMount(() => {
    const opener = document.activeElement as HTMLElement | null
    load()
    panel?.focus()
    return () => { if (opener && opener.isConnected) opener.focus() }
  })
</script>

<div class="modal-back lp-backdrop" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) onClose() }} onkeydown={onKeydown}>
  <div class="modal scheduled-panel lp-dialog" role="dialog" aria-modal="true" aria-labelledby="scheduled-title" tabindex="-1" bind:this={panel}>
    <h4 id="scheduled-title">Scheduled mail</h4>
    <p class="intro">Mail of this account that is waiting for its time, could not be sent, or went out in the last 30 days.</p>

    {#if error}<p class="problem" role="alert">{error}</p>{/if}
    {#if loaded && !error && items.length === 0}<p class="empty">No scheduled mail.</p>{/if}

    <ul class="list">
      {#each items as m (m.id)}
        <li class="item" data-testid="scheduled-item" data-status={m.status}>
          <div class="subject">{title(m)}</div>
          <div class="meta">To: {recipientList(m.to).join(', ')}</div>
          {#if m.attachmentCount}<div class="meta">{m.attachmentCount} attachment{m.attachmentCount === 1 ? '' : 's'}</div>{/if}
          {#if m.status === 'pending'}
            <div class="meta">Sends {when(m.scheduled)}</div>
            {#if m.lastError}<div class="meta">Retrying at {when(m.nextAttemptAt)} (attempt {m.attempts} failed: {m.lastError})</div>{/if}
          {:else if m.status === 'unknown'}
            <div class="failed">May already have been sent: {m.lastError}. Check with the recipient before you send it again.</div>
          {:else if m.status === 'failed'}
            <div class="failed">Not sent: {m.lastError || 'the server refused it'}</div>
          {:else if m.status === 'sent'}
            <div class="meta">Sent {when(m.sentAt || m.scheduled)}</div>
            {#if m.rejected?.length}<div class="failed">Not delivered to: {m.rejected.join(', ')}</div>{/if}
          {/if}
          <div class="item-actions">
            {#if m.status === 'pending'}
              <button type="button" disabled={busy !== null} aria-label={`Edit "${title(m)}"`} onclick={() => edit(m)}>Edit</button>
              <button type="button" class="danger" disabled={busy !== null} aria-label={`Cancel "${title(m)}"`} onclick={() => remove(m, 'Cancel')}>Cancel sending</button>
            {:else if m.status === 'failed' || m.status === 'unknown'}
              {#if m.status === 'unknown'}<button type="button" disabled={busy !== null} aria-label={`Send "${title(m)}" again`} onclick={() => sendAgain(m)}>Send again</button>{/if}
              <button type="button" disabled={busy !== null} aria-label={`Edit "${title(m)}"`} onclick={() => edit(m)}>Edit</button>
              <button type="button" class="danger" disabled={busy !== null} aria-label={`Discard "${title(m)}"`} onclick={() => remove(m, 'Discard')}>Discard</button>
            {/if}
          </div>
        </li>
      {/each}
    </ul>

    <div class="actions">
      <span class="spacer"></span>
      <button type="button" onclick={() => onClose()}>Close</button>
    </div>
  </div>
</div>

<style>
  .modal-back { position: fixed; inset: 0; background: rgba(0,0,0,0.4); z-index: 250; display: flex; align-items: center; justify-content: center; padding: 20px; }
  .modal { background: var(--color-bg); color: var(--color-text); border-radius: 14px; padding: 18px 20px 14px; width: min(560px, 92vw); max-height: 90vh; overflow-y: auto; box-shadow: 0 18px 60px rgba(0,0,0,0.35); border: 1px solid var(--color-border); }
  .modal:focus { outline: none; }
  .modal h4 { font-size: 15px; font-weight: 700; margin: 0 0 6px; }
  .intro { font-size: 12px; color: var(--color-text-secondary); margin: 0 0 12px; }
  .empty { font-size: 13px; color: var(--color-text-secondary); margin: 8px 0 14px; }
  .problem, .failed { font-size: 12px; color: var(--color-danger); overflow-wrap: anywhere; }
  .problem { margin: 0 0 10px; }
  .failed { margin-top: 4px; }
  .list { list-style: none; margin: 0 0 12px; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .item { border: 1px solid var(--color-border); border-radius: 8px; padding: 10px 12px; background: var(--color-bg-secondary); }
  .subject { font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
  .meta { font-size: 12px; color: var(--color-text-secondary); overflow-wrap: anywhere; }
  .item-actions { margin-top: 8px; display: flex; justify-content: flex-end; gap: 8px; }
  .item-actions button { padding: 6px 10px; min-height: 32px; border-radius: 6px; font-size: 12px; cursor: pointer; border: 1px solid var(--color-border); background: transparent; color: var(--color-text); }
  .item-actions button.danger { border-color: var(--color-danger); color: var(--color-danger); }
  .item-actions button:hover:not(:disabled) { background: var(--color-hover); }
  .item-actions button:disabled { opacity: 0.5; cursor: not-allowed; }
  .actions { display: flex; gap: 8px; margin-top: 6px; }
  .actions .spacer { flex: 1; }
  .actions button { padding: 8px 14px; border-radius: 6px; font-size: 13px; font-weight: 500; cursor: pointer; border: 1px solid var(--color-border); background: var(--color-bg-secondary); color: var(--color-text); }
</style>
