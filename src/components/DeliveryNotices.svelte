<script lang="ts">
  import { MailAPI } from '../api'
  import { offlineStatus, type Delivery } from '../lib/offlineStatus'
  import Banner from './Banner.svelte'

  let { onReview }: { onReview: (account: string) => void } = $props()

  let hidden = $state<string[]>([])
  let problem = $state('')
  const shown = $derived(($offlineStatus?.deliveries ?? []).filter((d) => !hidden.includes(d.id)))
  const delivered = $derived(shown.filter((d) => d.kind === 'no-copy'))
  const waiting = $derived(shown.filter((d) => d.kind !== 'no-copy'))

  const title = (d: Delivery) => `“${d.subject.trim() || '(no subject)'}”`

  function waitingText(list: Delivery[]): string {
    if (list.length > 1) return `${list.length} messages were not confirmed as sent.`
    return list[0].kind === 'unknown' ? `${title(list[0])} may already have been sent. Decide what to do with it.` : `${title(list[0])} could not be sent.`
  }

  async function dismiss(d: Delivery) {
    problem = ''
    hidden = [...hidden, d.id]
    try {
      await MailAPI.dismissDelivery(d.id)
    } catch (e) {
      hidden = hidden.filter((id) => id !== d.id)
      problem = `The notice could not be removed: ${e instanceof Error ? e.message : String(e)}`
    }
  }
</script>

{#each delivered as d (d.id)}
  <Banner warning testId="delivery-no-copy" title={`${title(d)} to ${d.to} was sent, but no copy could be saved in the Sent folder. You do not need to send it again.`} actionLabel="Dismiss" onAction={() => void dismiss(d)} />
{/each}
{#if waiting.length}
  <Banner warning testId="delivery-review" title={waitingText(waiting)} actionLabel="Review" onAction={() => onReview(waiting[0].account)} />
{/if}
{#if problem}<Banner warning title={problem} />{/if}
