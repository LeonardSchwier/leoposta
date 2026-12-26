<script lang="ts">
  import { onMount } from 'svelte'
  import { MailAPI } from '../api'
  import type { MailMessage } from '../store'
  import Dialog from './Dialog.svelte'

  let { name, addresses, onClose, onOpen }: { name: string, addresses: string[], onClose: () => void, onOpen: (message: MailMessage) => void } = $props()

  let messages = $state.raw<MailMessage[]>([])
  let total = $state(0)
  let failed = $state.raw<string[]>([])
  let loading = $state(true)
  let problem = $state('')

  async function load() {
    try {
      const data = await MailAPI.contactMail(addresses)
      messages = data.messages ?? []
      total = data.total ?? messages.length
      failed = data.failed ?? []
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e)
    } finally {
      loading = false
    }
  }

  const day = (value: string) => new Date(value).toLocaleDateString()

  onMount(() => { void load() })
</script>

<Dialog label={`Mail with ${name}`} {onClose} wide>
  {#if loading}
    <p role="status">Searching all folders…</p>
  {:else if problem}
    <p class="problem" role="alert">{problem}</p>
  {:else if !messages.length}
    <p role="status">No mail with this contact.</p>
  {:else if total > messages.length}
    <p role="status">The newest {messages.length} of {total} messages.</p>
  {/if}
  {#if failed.length}<p class="problem" role="alert">Not searched: {failed.join(', ')}</p>{/if}
  <ul>
    {#each messages as message (`${message.folder}/${message.id}`)}
      <li>
        <button type="button" onclick={() => onOpen(message)}>
          <span class="subject">{message.subject}</span>
          <span class="detail">{message.from} · {message.folder} · {day(message.date)}</span>
        </button>
      </li>
    {/each}
  </ul>
</Dialog>

<style>
  ul { list-style: none; margin: 0; padding: 0; }
  button { display: flex; flex-direction: column; width: 100%; padding: 8px 10px; border: none; border-radius: 8px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; overflow-wrap: anywhere; }
  button:hover { background: var(--color-hover); }
  .detail { font-size: 12px; color: var(--color-text-secondary); }
  .problem { color: var(--color-danger); }
</style>
