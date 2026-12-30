<script lang="ts">
  import { onMount, onDestroy } from 'svelte'
  import Banner from './Banner.svelte'
  import { MailAPI } from '../api'
  import { listScope } from '../store'
  import { preferences } from '../lib/preferences'
  import { formatDateTime, localeFor } from '../lib/dateFormat'

  let { messageId, folder, onWoken, onError }: { messageId: string, folder: string, onWoken: (id: string, folder: string, scope: string | null) => void, onError: (message: string) => void } = $props()

  let record = $state<{ id: string, until: number } | null>(null)
  let busy = false
  let gone = false

  const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

  onMount(() => {
    MailAPI.snoozedMessage(messageId, folder)
      .then((r) => { if (!gone) record = r.snoozed })
      .catch((e: unknown) => { if (!gone) onError(`The snooze time could not be read: ${message(e)}`) })
  })
  onDestroy(() => { gone = true })

  async function wake() {
    if (busy || !record) return
    busy = true
    const id = messageId
    const from = folder
    const scope = listScope()
    try {
      await MailAPI.wake(record.id)
      onWoken(id, from, scope)
    } catch (e) {
      if (!gone) onError(message(e))
    } finally {
      busy = false
    }
  }
</script>

{#if record}
  <Banner title={`Snoozed until ${formatDateTime(new Date(record.until), localeFor($preferences.dateLocale))}`} actionLabel="Wake Now" onAction={wake} />
{/if}
