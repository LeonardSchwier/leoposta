<script lang="ts">
  import { ApiError, SubscriptionAPI, type CalSubscription } from '../api'
  import { focusOnMount } from './attach'
  import Icon from './Icon.svelte'

  interface Props {
    subscriptions: CalSubscription[]
    hidden: string[]
    loadError: string
    ontoggle: (id: string) => void
    onchange: () => Promise<void>
    showToast: (message: string, ms?: number) => void
  }
  let { subscriptions, hidden, loadError, ontoggle, onchange, showToast }: Props = $props()

  let url = $state('')
  let name = $state('')
  let error = $state('')
  let busy = $state(false)
  let renaming = $state<string | null>(null)
  let newName = $state('')

  async function run(action: () => Promise<void>) {
    if (busy) return
    busy = true
    error = ''
    try {
      await action()
      await onchange()
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
      if (e instanceof ApiError && e.status === 404) {
        renaming = null
        await onchange()
      }
    } finally { busy = false }
  }

  function subscribe(e: SubmitEvent) {
    e.preventDefault()
    if (!url.trim()) return
    run(async () => {
      const { subscription } = await SubscriptionAPI.add(url.trim(), name.trim())
      url = ''
      name = ''
      showToast(`Subscribed to ${subscription.name}`)
    })
  }

  function startRename(sub: CalSubscription) {
    renaming = sub.id
    newName = sub.name
  }

  function rename(e: SubmitEvent) {
    e.preventDefault()
    const id = renaming
    if (!id || !newName.trim()) return
    run(async () => {
      await SubscriptionAPI.rename(id, newName.trim())
      renaming = null
    })
  }

  function remove(sub: CalSubscription) {
    if (!confirm(`Remove the subscription "${sub.name}"?`)) return
    run(async () => { await SubscriptionAPI.remove(sub.id) })
  }

  function onRenameKey(e: KeyboardEvent) {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    renaming = null
  }
</script>

<div class="subs" data-testid="subscriptions">
  <h3>Subscribed</h3>
  {#each subscriptions as sub (sub.id)}
    {#if renaming === sub.id}
      <form class="rename" onsubmit={rename}>
        <input type="text" bind:value={newName} maxlength="80" aria-label={`New name for ${sub.name}`} onkeydown={onRenameKey} {@attach focusOnMount} />
        <button type="submit" disabled={busy || !newName.trim()}>Save</button>
        <button type="button" onclick={() => { renaming = null }}>Cancel</button>
      </form>
    {:else}
      <div class="row">
        <label title={sub.host}>
          <input type="checkbox" checked={!hidden.includes(sub.id)} onchange={() => ontoggle(sub.id)} aria-label={sub.name} />
          <span class="name">{sub.name}</span>
        </label>
        <button type="button" class="tool" onclick={() => startRename(sub)} disabled={busy} aria-label={`Rename ${sub.name}`} title="Rename"><Icon name="edit" /></button>
        <button type="button" class="tool" onclick={() => remove(sub)} disabled={busy} aria-label={`Remove ${sub.name}`} title="Remove subscription"><Icon name="trash" /></button>
      </div>
    {/if}
  {/each}
  <form class="add" onsubmit={subscribe}>
    <input type="text" inputmode="url" bind:value={url} aria-label="Calendar address" placeholder="webcal:// or https://…" autocomplete="off" spellcheck="false" />
    <input type="text" bind:value={name} maxlength="80" aria-label="Name of the subscription" placeholder="Name (optional)" />
    <button type="submit" disabled={busy || !url.trim()}>{busy ? 'Working…' : 'Subscribe'}</button>
  </form>
  {#if error || loadError}<p class="error" role="alert">{error || loadError}</p>{/if}
</div>

<style>
  .subs { margin-top: 12px; font-size: 13px; }
  h3 { margin: 0 8px 4px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.6px; color: var(--color-text-secondary); }
  .row { display: flex; align-items: center; }
  label { display: flex; flex: 1; min-width: 0; align-items: center; gap: 8px; padding: 7px 8px; cursor: pointer; }
  label input { width: 14px; height: 14px; flex: none; margin: 0; accent-color: var(--color-accent); }
  .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tool { flex: none; display: inline-flex; padding: 5px; border: none; border-radius: 6px; background: transparent; color: var(--color-text-secondary); cursor: pointer; }
  .tool:hover:not(:disabled) { background: var(--color-hover); color: var(--color-text); }
  form { display: flex; gap: 4px; padding: 4px 2px; }
  .add { flex-direction: column; }
  .rename input { flex: 1; min-width: 0; }
  form input { padding: 6px 8px; border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-bg); color: var(--color-text); font: inherit; font-size: 12px; }
  form button { padding: 6px 8px; border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-bg-secondary); color: var(--color-text); font-size: 12px; cursor: pointer; }
  form button:disabled { opacity: 0.4; cursor: default; }
  .error { margin: 4px 8px; font-size: 12px; color: var(--color-danger); overflow-wrap: anywhere; }
</style>
