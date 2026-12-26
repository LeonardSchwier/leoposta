<script lang="ts">
  import { untrack } from 'svelte'
  import { AccountAPI, OfflineAPI } from '../api'
  import type { MailAccount } from '../store'
  import { healthIssues, isSyncing, type HealthAction, type HealthCheck } from '../lib/health'
  import { offlineStatus } from '../lib/offlineStatus'

  let { accounts, onEdit, onShowChanges, checks = $bindable() }: { accounts: MailAccount[], onEdit: (a: MailAccount) => void, onShowChanges: () => void, checks: Record<string, HealthCheck | undefined> } = $props()

  let checking = $state<Record<string, boolean>>({})
  let busy = $state('')
  let errors = $state<Record<string, string>>({})

  const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

  async function check(email: string) {
    if (checking[email]) return
    checking[email] = true
    errors[email] = ''
    try {
      checks[email] = await AccountAPI.check(email)
    } catch (e) {
      checks[email] = undefined
      errors[email] = message(e) === 'too_many_requests' ? 'Too many checks. Wait a minute, then check again.' : `The check could not run: ${message(e)}`
    } finally {
      checking[email] = false
    }
  }

  async function repair(a: MailAccount, action: HealthAction) {
    if (action === 'check') return check(a.email)
    if (action === 'edit') return onEdit(a)
    if (action === 'offline') return onShowChanges()
    busy = a.email
    errors[a.email] = ''
    try {
      if (action === 'sync') await OfflineAPI.sync(a.email)
      else if (action === 'resume') await OfflineAPI.pause(a.email, false)
      else await OfflineAPI.dismissFailed(a.email)
    } catch (e) {
      errors[a.email] = message(e)
    } finally {
      busy = ''
    }
  }

  untrack(() => { for (const a of accounts) if (!checks[a.email]) void check(a.email) })
</script>

{#if !accounts.length}
  <div class="form-section"><p class="hint">No account is set up.</p></div>
{/if}
{#each accounts as a (a.id)}
  {@const offline = $offlineStatus?.accounts.find((o) => o.email === a.email)}
  {@const issues = healthIssues(!!a.passwordLocked && !checks[a.email]?.ok, offline, checks[a.email])}
  <div class="form-section" data-testid="health-account">
    <h3>{a.email}</h3>
    {#if checking[a.email]}
      <p class="hint" role="status">Checking the sign-in…</p>
    {:else if !issues.length && checks[a.email]?.ok && offline && !isSyncing(offline)}
      <p class="health-ok" role="status">Sign-in for mail and sending works. Nothing needs your attention.</p>
    {/if}
    {#if isSyncing(offline)}<p class="hint" role="status">Syncing…</p>{/if}
    {#each issues as found (found.id)}
      <div class="health-issue" data-testid="health-{found.id}">
        <p class="health-title">{found.title}</p>
        <p class="hint">{found.meaning}</p>
        {#if found.detail}<p class="hint health-detail">{found.detail}</p>{/if}
        <div class="health-actions">
          {#each found.actions as action (action.id)}
            <button class="btn-secondary" disabled={busy === a.email || checking[a.email] || (action.id === 'sync' && isSyncing(offline))} onclick={() => repair(a, action.id)}>{action.label}</button>
          {/each}
        </div>
      </div>
    {/each}
    {#if errors[a.email]}<div class="error-banner" role="alert">{errors[a.email]}</div>{/if}
    {#if !checking[a.email] && !issues.some((i) => i.actions.some((x) => x.id === 'check'))}
      <div class="health-actions"><button class="btn-secondary" onclick={() => check(a.email)}>Check Again</button></div>
    {/if}
  </div>
{/each}

<style>
  h3 { margin: 0 0 8px; padding-top: 8px; font-size: 14px; font-weight: 600; }
  .health-ok { margin: 0 0 8px; font-size: 14px; }
  .health-issue { margin: 0 0 12px; }
  .health-title { margin: 0 0 4px; font-size: 14px; font-weight: 600; }
  .health-detail { overflow-wrap: anywhere; }
  .health-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 8px; margin: 4px 0 8px; }
</style>
