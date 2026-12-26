<script lang="ts">
  import { onMount } from 'svelte'
  import { MailAPI } from '../api'
  import { store } from '../store'

  interface Damaged { name: string, movedTo: string, at: string }

  const DISMISSED_KEY = 'leoposta.dismissedDamagedFiles'
  let notes = $state<Damaged[]>([])
  let locked = $state<string[]>([])

  function dismissed(): string[] {
    try {
      const v = JSON.parse(localStorage.getItem(DISMISSED_KEY) || '[]')
      return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []
    } catch { return [] }
  }

  const WHAT: Record<string, string> = {
    'accounts.json': 'Your account settings could not be read',
    'account.json': 'Your account settings could not be read',
    'scheduled.json': 'The list of scheduled mail could not be read',
    'rules.json': 'Your mail rules could not be read'
  }
  const what = (d: Damaged) => WHAT[d.name] || `${d.name} could not be read`

  const closedLocked = new Set<string>()

  async function refresh() {
    try {
      const status: { damagedFiles?: Damaged[], lockedPasswords?: string[] } = await MailAPI.status()
      locked = (Array.isArray(status?.lockedPasswords) ? status.lockedPasswords : []).filter((e) => !closedLocked.has(e))
      const list: Damaged[] = Array.isArray(status?.damagedFiles) ? status.damagedFiles : []
      const hidden = new Set(dismissed())
      notes = list.filter((d) => d && typeof d.movedTo === 'string' && !hidden.has(d.movedTo))
    } catch { }
  }

  onMount(() => {
    let seen: unknown
    return store.subscribe((s) => {
      if (s.accounts === seen) return
      seen = s.accounts
      void refresh()
    })
  })

  function closeLocked(email: string) {
    closedLocked.add(email)
    locked = locked.filter((e) => e !== email)
  }

  function dismiss(d: Damaged) {
    const next = [...new Set([...dismissed(), d.movedTo])].slice(-50)
    try { localStorage.setItem(DISMISSED_KEY, JSON.stringify(next)) } catch { }
    notes = notes.filter((n) => n !== d)
  }
</script>

{#each notes as d (d.movedTo)}
  <div class="damaged-note" role="alert">
    <span class="damaged-ico" aria-hidden="true">⚠️</span>
    <p>
      <b>{what(d)}</b> (the file was damaged, e.g. by a crash while saving). Leoposta started without it.
      The damaged file is kept so it can be recovered: <code data-no-drag>{d.movedTo}</code>
    </p>
    <button type="button" onclick={() => dismiss(d)} aria-label={`Dismiss the notice about ${d.name}`}>Dismiss</button>
  </div>
{/each}

{#each locked as email (email)}
  <div class="damaged-note" role="alert">
    <span class="damaged-ico" aria-hidden="true">⚠️</span>
    <p>
      <b>The stored password of {email} cannot be read</b> (the key it was encrypted with is not available).
      Enter it again in Preferences &gt; Accounts, or make the key available and restart Leoposta.
    </p>
    <button type="button" onclick={() => closeLocked(email)} aria-label={`Dismiss the notice about ${email}`}>Dismiss</button>
  </div>
{/each}

<style>
  .damaged-note {
    display: flex; align-items: flex-start; gap: 10px; margin: 8px 12px; padding: 10px 14px;
    border: 1px solid var(--color-border); border-left: 4px solid var(--color-star, #c90);
    border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font-size: 13px;
  }
  .damaged-note p { flex: 1; margin: 0; line-height: 1.45; }
  .damaged-note code { word-break: break-all; font-size: 12px; }
  .damaged-note button {
    flex-shrink: 0; padding: 4px 10px; font-size: 13px; cursor: pointer;
    border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-bg); color: var(--color-text);
  }
</style>
