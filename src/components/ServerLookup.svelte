<script lang="ts">
  import { onDestroy } from 'svelte'
  import { AccountAPI, type ServerSettings } from '../api'

  let { email, onFound, onBusy }: { email: string, onFound: (settings: ServerSettings) => void, onBusy?: (busy: boolean) => void } = $props()

  const SOURCE = { database: 'the public settings database', dns: 'the DNS records of the domain', mx: 'the settings of the mail provider behind the domain' }

  let busy = $state(false)
  let result = $state<{ email: string, text: string, warning: string, failed: boolean } | null>(null)
  const shown = $derived(result?.email === email.trim() ? result : null)

  let disposed = false

  onDestroy(() => {
    disposed = true
    onBusy?.(false)
  })

  async function lookUp() {
    const asked = email.trim()
    if (busy) return
    busy = true
    onBusy?.(true)
    result = null
    try {
      const { settings } = await AccountAPI.lookup(asked)
      if (disposed || email.trim() !== asked) return
      if (settings) onFound(settings)
      result = {
        email: asked,
        failed: false,
        text: settings ? `Filled in from ${SOURCE[settings.source]}. Check the values, then save.${settings.imap.tls && settings.smtp.tls ? '' : ' A server with "Use SSL/TLS" off still encrypts, with STARTTLS.'}` : 'No settings were found. Enter them below.',
        warning: settings?.elsewhere.length ? `${settings.elsewhere.join(' and ')} ${settings.elsewhere.length > 1 ? 'are' : 'is'} outside your mail domain. Check that this is your mail provider before you enter the password.` : '',
      }
    } catch (e) {
      if (disposed || email.trim() !== asked) return
      result = { email: asked, failed: true, text: e instanceof Error ? e.message : String(e), warning: '' }
    } finally {
      busy = false
      if (!disposed) onBusy?.(false)
    }
  }
</script>

<div class="lookup">
  <button type="button" class="btn-secondary" disabled={busy || !email.includes('@')} onclick={lookUp}>{busy ? 'Looking up…' : 'Look Up Server Settings'}</button>
  <p class="note" role="status">{shown && !shown.failed ? shown.text : ''}</p>
  {#if shown?.failed}<p class="note failed" role="alert">{shown.text}</p>{/if}
  {#if shown?.warning}<p class="note warning" role="alert">{shown.warning}</p>{/if}
</div>

<style>
  .lookup { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; margin-bottom: 12px; }
  .note:empty { display: none; }
  .note { margin: 0; font-size: 12px; color: var(--color-text-secondary); overflow-wrap: anywhere; }
  .failed { color: var(--color-danger); }
  .warning { color: var(--color-warn); font-weight: 600; }
</style>
