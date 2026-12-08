<script lang="ts">
  import { onMount } from 'svelte'
  import Dialog from './Dialog.svelte'
  import { MailAPI } from '../api'
  import { receivedChain, type Hop } from '../lib/receivedChain'

  let { messageId, folder, subject = '', onClose }: { messageId: string, folder: string, subject?: string, onClose: () => void } = $props()

  let headers = $state('')
  let truncated = $state(false)
  let error = $state('')
  let loading = $state(true)
  let copied = $state(false)
  const hops: Hop[] = $derived(receivedChain(headers))

  onMount(() => {
    MailAPI.rawHeaders(messageId, folder)
      .then((r) => { headers = r.headers; truncated = r.truncated })
      .catch((e: unknown) => { error = e instanceof Error ? e.message : String(e) })
      .finally(() => { loading = false })
  })

  async function copy() {
    try {
      await navigator.clipboard.writeText(headers)
      copied = true
    } catch (e) {
      error = `Could not copy: ${e instanceof Error ? e.message : String(e)}`
    }
  }
</script>

<Dialog label="Message Headers" {onClose} wide class="headers-dialog">
  {#if subject}<p class="subject">{subject}</p>{/if}
  {#if loading}
    <p class="hint" role="status">Loading…</p>
  {:else if error}
    <p class="problem" role="alert">{error}</p>
  {/if}
  {#if hops.length}
    <h3>Route</h3>
    <ol class="route" data-testid="received-chain">
      {#each hops as h, i (i)}
        <li>
          <span class="hop-from">{h.from || '(unknown sender)'}{#if h.ip}{' '}<span class="ip">{h.ip}</span>{/if}</span>
          <span class="hop-by">→ {h.by || '(unknown)'}</span>
          {#if h.date}<span class="hop-date">{h.date}</span>{/if}
        </li>
      {/each}
    </ol>
  {/if}
  {#if headers}
    <div class="raw-head">
      <h3>Raw headers</h3>
      <button type="button" class="copy" onclick={copy}>{copied ? 'Copied' : 'Copy'}</button>
    </div>
    <pre class="raw" data-testid="raw-headers">{headers}</pre>
    {#if truncated}<p class="hint">Only the first 256 KiB are shown.</p>{/if}
  {/if}
</Dialog>

<style>
  .subject { margin: 0 0 12px; font-weight: 700; overflow-wrap: anywhere; }
  h3 { margin: 12px 0 6px; font-size: inherit; font-weight: 700; }
  .hint { color: var(--color-text-secondary); }
  .problem { color: var(--color-danger); overflow-wrap: anywhere; }
  .route {
    margin: 0;
    padding: 6px 12px 6px 32px;
    background: var(--card-bg-color, var(--color-bg));
    border-radius: var(--card-radius, 12px);
    box-shadow: var(--card-shadow, 0 0 0 1px var(--color-border));
  }
  .route li { display: list-item; list-style: decimal; padding: 6px 0; overflow-wrap: anywhere; }
  .route li::marker { color: var(--color-text-secondary); font-weight: 700; }
  .hop-by { margin-left: 8px; }
  .route li + li { box-shadow: inset 0 1px var(--card-shade-color, var(--color-border)); }
  .hop-from { font-weight: 700; }
  .ip, .hop-date { font-family: var(--font-mono, monospace); font-size: 90%; color: var(--color-text-secondary); }
  .hop-date { display: block; }
  .raw-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .copy {
    min-height: 34px;
    padding: 0 14px;
    border: none;
    border-radius: var(--button-radius, 9px);
    background: color-mix(in srgb, currentColor 10%, transparent);
    color: inherit;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  .copy:hover { background: color-mix(in srgb, currentColor 15%, transparent); }
  .raw {
    margin: 0;
    max-height: 50vh;
    overflow: auto;
    padding: 10px 12px;
    border-radius: var(--card-radius, 12px);
    background: color-mix(in srgb, currentColor 6%, transparent);
    font-family: var(--font-mono, monospace);
    font-size: 90%;
    line-height: 1.45;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
    -webkit-user-select: text;
  }
</style>
