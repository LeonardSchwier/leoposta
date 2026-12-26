<script lang="ts">
  import { onMount, onDestroy, type Snippet } from 'svelte'
  import ThreadMessage from './ThreadMessage.svelte'
  import { MailAPI, type ThreadEntry } from '../api'
  import { getState, updateMessage, adjustUnseen, type MailMessage } from '../store'
  import { preferences } from '../lib/preferences'
  import { formatDateTime, localeFor } from '../lib/dateFormat'
  import type { Saved } from '../lib/attachmentDownload'

  let { id, folder, enabled, onSaved, children }: { id: string, folder: string, enabled: boolean, onSaved: (saved: Saved) => void, children: Snippet } = $props()

  interface Opened { open: boolean, loading: boolean, message: MailMessage | null, error: string }

  let entries = $state<ThreadEntry[]>([])
  let loading = $state(false)
  let problem = $state('')
  let notes = $state<string[]>([])
  let opened = $state<Record<string, Opened>>({})
  const request = new AbortController()

  const reason = (e: unknown) => (e instanceof Error ? e.message : String(e))
  const keyOf = (e: ThreadEntry) => `${e.folder}/${e.id}`
  const at = $derived(entries.findIndex((e) => e.current))
  const earlier = $derived(at < 0 ? [] : entries.slice(0, at))
  const later = $derived(at < 0 ? [] : entries.slice(at + 1))
  const when = (date: string) => formatDateTime(new Date(date), localeFor($preferences.dateLocale))

  onMount(() => {
    if (!enabled) return
    loading = true
    MailAPI.thread(id, folder, request.signal)
      .then((r) => {
        entries = r.messages
        notes = [
          ...(r.truncated ? ['This conversation is long. Only part of it is shown.'] : []),
          ...(r.failed.length ? [`Not searched: ${r.failed.join(', ')}.`] : [])
        ]
      })
      .catch((e: unknown) => { if (!request.signal.aborted) problem = `The conversation could not be loaded: ${reason(e)}` })
      .finally(() => { loading = false })
  })
  onDestroy(() => request.abort())

  function markRead(entry: ThreadEntry) {
    if (entry.flags?.includes('\\Seen')) return
    entry.flags = [...(entry.flags || []), '\\Seen']
    if (entry.folder !== getState().activeFolder) return
    updateMessage(entry.id, { flags: entry.flags })
    adjustUnseen(entry.folder, -1)
  }

  async function load(entry: ThreadEntry) {
    const state = opened[keyOf(entry)]
    state.loading = true
    state.error = ''
    try {
      const data = await MailAPI.message(entry.id, entry.folder || folder)
      state.message = { ...entry, ...data, folder: entry.folder, bodyLoaded: true }
      markRead(entry)
    } catch (e) {
      state.error = `The message could not be loaded: ${reason(e)}`
    } finally {
      state.loading = false
    }
  }

  function toggle(entry: ThreadEntry) {
    const key = keyOf(entry)
    opened[key] ??= { open: false, loading: false, message: null, error: '' }
    const state = opened[key]
    state.open = !state.open
    if (state.open && !state.message && !state.loading) void load(entry)
  }
</script>

{#snippet list(items: ThreadEntry[], label: string)}
  {#if items.length}
    <ul class="thread" aria-label={label} data-testid="conversation">
      {#each items as entry (keyOf(entry))}
        {@const state = opened[keyOf(entry)]}
        <li class="thread-item" data-testid="conversation-item">
          <button type="button" class="thread-head" class:unread={!entry.flags?.includes('\\Seen')} aria-expanded={state?.open ?? false} onclick={() => toggle(entry)}>
            <span class="thread-from">{entry.from || entry.fromAddress || '(no sender)'}</span>
            <span class="thread-subject">{entry.subject}</span>
            <span class="thread-where">{entry.folder}</span>
            <span class="thread-date">{when(entry.date || '')}</span>
          </button>
          {#if state?.open}
            {#if state.loading}
              <p class="thread-note" aria-busy="true">Loading…</p>
            {:else if state.error}
              <p class="thread-note failed" role="alert">{state.error}</p>
              <button type="button" class="thread-retry" onclick={() => void load(entry)}>Try Again</button>
            {:else if state.message}
              <ThreadMessage message={state.message} {onSaved} />
            {/if}
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
{/snippet}

{#if loading}<p class="thread-note" aria-busy="true">Loading conversation…</p>{/if}
{#if problem}<p class="thread-note failed" role="alert">{problem}</p>{/if}
{#each notes as note (note)}<p class="thread-note">{note}</p>{/each}
{@render list(earlier, 'Earlier in this conversation')}
{@render children()}
{@render list(later, 'Later in this conversation')}

<style>
  .thread { list-style: none; margin: 0 0 12px; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .thread:last-child { margin: 16px 0 0; }
  .thread-item { border: 1px solid var(--color-border); border-radius: var(--radius-sm); }
  .thread-head { display: flex; align-items: baseline; gap: 10px; width: 100%; padding: 8px 12px; border: 0; background: transparent; color: var(--color-text); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
  .thread-head:hover { background: var(--color-hover); }
  .thread-head.unread { font-weight: 700; }
  .thread-from { flex-shrink: 0; max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .thread-subject { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-text-secondary); }
  .thread-where, .thread-date { flex-shrink: 0; font-size: 12px; color: var(--color-text-secondary); }
  .thread-note { margin: 0 12px 8px; font-size: 13px; color: var(--color-text-secondary); }
  .thread-note.failed { color: var(--color-danger); }
  .thread-retry { margin: 0 12px 8px; padding: 4px 10px; font-size: 13px; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); cursor: pointer; }
</style>
