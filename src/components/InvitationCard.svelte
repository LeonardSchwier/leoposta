<script lang="ts">
  import { remindersChanged } from '../lib/reminders'
  import { onMount, onDestroy } from 'svelte'
  import Icon from './Icon.svelte'
  import ConfirmDialog from './ConfirmDialog.svelte'
  import JoinMeeting from './JoinMeeting.svelte'
  import { CalendarAPI, ApiError, DefaultsAPI, InvitationAPI, type InvitationResult } from '../api'
  import { ownerOf, uidOf } from '../lib/mailRef'
  import { getActiveAccount } from '../store'
  import { TRIED_AT_AN_UNKNOWN_TIME } from '../lib/sendId'
  import { attemptKey, readAnswer, startAnswer, finishAnswer, type OpenAnswer } from '../lib/invitationAttempt'
  import { preferences } from '../lib/preferences'
  import { localeFor } from '../lib/dateFormat'
  import { invitationView, conflictText, pickCollection, formatWhen, type Invitation, type StoredCopy, type Partstat } from '../lib/invitation'

  let { messageId, originalId = '', folder, invitation, sender }: { messageId: string, originalId?: string, folder: string, invitation: Invitation, sender: string } = $props()

  const ANSWER_TEXT: Record<Partstat, string> = { ACCEPTED: 'You accepted', TENTATIVE: 'You tentatively accepted', DECLINED: 'You declined' }
  const DONE_TEXT: Record<Partstat, string> = { ACCEPTED: 'Accepted — the organizer was told.', TENTATIVE: 'Tentatively accepted — the organizer was told.', DECLINED: 'Declined — the organizer was told.' }

  let calendar = $state('')
  let calendarName = $state('')
  let hasCalendar = $state(false)
  let offline = $state(false)
  let stale = $state(false)
  let checkFailed = $state(false)
  let stored = $state<StoredCopy | null>(null)
  let loading = $state(true)
  let busy = $state(false)
  let sent = $state<Partstat | null>(null)
  let error = $state('')
  let info = $state('')
  let question = $state<{ removes: boolean, answers: boolean, go: () => void } | null>(null)
  let repeat = $state<{ text: string, go: () => void } | null>(null)
  let answerKey = ''
  let unanswered = $state<OpenAnswer | null>(null)
  let blocked = $state(false)
  let unverified = $state(false)
  const pendingText: Record<Partstat, string> = {
    ACCEPTED: 'The delivery of your acceptance is not confirmed.',
    TENTATIVE: 'The delivery of your tentative answer is not confirmed.',
    DECLINED: 'The delivery of your decline is not confirmed.'
  }
  let gone = false

  const inv = $derived(invitation)
  const view = $derived(invitationView(inv, stored, hasCalendar))
  const chosen = $derived(sent ?? view.chosen)
  const declinedAndGone = $derived(sent === 'DECLINED' && !stored)
  const status = $derived(sent && (!view.add || declinedAndGone) ? ANSWER_TEXT[sent] : view.status)
  const when = $derived(formatWhen(inv, localeFor($preferences.dateLocale)))
  const organizer = $derived(inv.organizer)
  const otherSender = $derived(!!organizer && inv.method !== 'CANCEL' && organizer.address.toLowerCase() !== sender.toLowerCase())

  const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

  onMount(async () => {
    if (inv.offline) {
      offline = true
      loading = false
      return
    }
    if (view.answer) {
      try {
        const owner = ownerOf(messageId) || getActiveAccount()?.email || inv.own?.address || ''
        answerKey = await attemptKey(owner.toLowerCase(), folder, uidOf(messageId), originalId, inv)
        if (gone) return
        unanswered = readAnswer(answerKey)
      } catch {
        blocked = true
      }
    }
    try {
      const [cals, defaults] = await Promise.all([
        CalendarAPI.calendars(ownerOf(messageId) || undefined),
        DefaultsAPI.get(ownerOf(messageId) || undefined).catch(() => ({ calendar: '', addressBook: '' }))
      ])
      if (gone) return
      calendar = cals.configured ? pickCollection(cals.calendars, defaults.calendar) : ''
      calendarName = cals.calendars.find((c: { uri: string, name: string }) => c.uri === calendar)?.name || ''
      const state = await InvitationAPI.get(messageId, folder, calendar)
      if (gone) return
      offline = state.offline === true
      unverified = state.unverified === true
      stored = state.stored
      hasCalendar = state.calendar
    } catch (e) {
      if (gone) return
      checkFailed = true
      error = `The calendar could not be checked: ${message(e)}`
    } finally {
      if (!gone) loading = false
    }
  })
  onDestroy(() => { gone = true })

  async function run(action: () => Promise<InvitationResult>, done: (r: InvitationResult) => void, again?: () => void) {
    if (busy) return
    busy = true
    error = ''
    info = ''
    try {
      const r = await action()
      if (gone) return
      stored = r.stored
      done(r)
    } catch (e) {
      if (gone) return
      if (e instanceof ApiError && e.code === 'invitation_offline') {
        offline = true
        return
      }
      if (e instanceof ApiError && e.code === 'calendar_conflict') stale = true
      error = message(e)
      if (again && e instanceof ApiError && e.code === 'send_unknown') repeat = { text: error, go: again }
    } finally {
      if (!gone) busy = false
    }
  }

  function ask(removes: boolean, answers: boolean, go: (confirmed: boolean) => void) {
    if (stored?.conflict) question = { removes, answers, go: () => go(true) }
    else go(false)
  }

  const add = () => ask(false, false, (ok) => run(() => InvitationAPI.add(messageId, folder, calendar, ok, stored?.preview), () => { remindersChanged.update((n) => n + 1); info = calendarName ? `Saved in ${calendarName}.` : 'Saved in your calendar.' }))
  const remove = () => ask(true, false, (ok) => run(() => InvitationAPI.remove(messageId, folder, calendar, ok, stored?.preview), () => { remindersChanged.update((n) => n + 1); info = 'Removed from your calendar.' }))
  const reply = (p: Partstat) => ask(p === 'DECLINED', true, (ok) => answer(p, ok))
  function answer(p: Partstat, ok: boolean, resend = false) {
    void run(async () => {
      const previous = unanswered
      try {
        unanswered = startAnswer(answerKey, p, unanswered)
      } catch {
        blocked = true
        throw new Error('The previous reply could not be checked. Reopen this invitation.')
      }
      const { sendId } = unanswered
      const request = { sendId, preview: stored?.preview, ...(previous ? { attemptedAt: TRIED_AT_AN_UNKNOWN_TIME } : {}), ...(resend ? { resend } : {}) }
      const result = await InvitationAPI.reply(messageId, folder, hasCalendar || checkFailed ? calendar : '', p, ok, request).catch((e) => {
        if (!previous && e instanceof ApiError && (e.code === 'invitation_offline' || e.code === 'calendar_conflict')) {
          clearAnswer(sendId)
        }
        throw e
      })
      if (result.sent) clearAnswer(sendId)
      return result
    }, (r) => answered(p, r), () => answer(p, ok, true))
  }
  function clearAnswer(sendId: string) {
    try {
      finishAnswer(answerKey, sendId)
      unanswered = null
    } catch {
      blocked = true
    }
  }

  function answered(p: Partstat, r: InvitationResult) {
    sent = p
    const unsaved = checkFailed && !calendar
    if (r.stored) { hasCalendar = true; checkFailed = false }
    if (r.calendarError) {
      stale = true
      error = `The reply was sent, but the calendar could not be updated: ${r.calendarError}`
    } else info = unsaved ? `${DONE_TEXT[p]} Your calendar was not updated.` : DONE_TEXT[p]
  }
</script>

<section class="invitation" aria-label="Invitation">
  <div class="inv-icon"><Icon name="calendar" size={20} /></div>
  <div class="inv-main">
    <h3 class="inv-title">{inv.summary || '(untitled)'}</h3>
    <p class="inv-when">{when}{#if inv.recurring}{' '}· repeats{/if}{#if inv.location}{' '}· {inv.location}{/if}</p>
    {#if organizer}
      <p class="inv-meta" data-testid="invitation-organizer">Organizer: {#if organizer.name}<bdi>{organizer.name}</bdi> &lt;<bdi>{organizer.address}</bdi>&gt;{:else}<bdi>{organizer.address}</bdi>{/if}</p>
    {/if}
    {#if otherSender && organizer}
      <p class="inv-warning" data-testid="invitation-sender-warning">This mail came from <bdi>{sender || 'an unknown address'}</bdi>, but an answer goes to <bdi>{organizer.address}</bdi>.</p>
    {/if}
    {#if inv.meeting && inv.method !== 'CANCEL'}<JoinMeeting meeting={inv.meeting} />{/if}
    {#if offline}
      <p class="inv-meta" role="status">Reconnect to the mail server and reopen this invitation to respond.</p>
    {:else if unverified}
      <p class="inv-warning" role="alert">The calendar server did not provide a strong version for this event. Check with your calendar provider before responding.</p>
    {:else if loading}
      <p class="inv-meta" role="status">Checking your calendar…</p>
    {:else if status}
      <p class="inv-status" data-testid="invitation-status">{status}{#if calendarName && hasCalendar && inv.method !== 'CANCEL' && !declinedAndGone}{' '}· {calendarName}{/if}</p>
    {/if}
    {#if !offline && !loading && blocked}
      <p class="inv-warning" role="alert">Your reply delivery history is unavailable. Check Sent and restore browser storage before answering.</p>
    {:else if unanswered && !busy && !offline && !unverified}
      <p class="inv-warning" role="status">{pendingText[unanswered.partstat]} Check Sent before retrying the same answer.</p>
    {/if}
    {#if !offline && !unverified && !stale && !loading && (view.answer || view.add || view.remove)}
      <div class="inv-actions">
        {#if view.answer && !blocked}
          <div class="linked" role="group" aria-label="Answer">
            {#if !unanswered || unanswered.partstat === 'ACCEPTED'}
              <button type="button" aria-pressed={chosen === 'ACCEPTED'} disabled={busy} onclick={() => reply('ACCEPTED')}>Accept</button>
            {/if}
            {#if !unanswered || unanswered.partstat === 'TENTATIVE'}
              <button type="button" aria-pressed={chosen === 'TENTATIVE'} disabled={busy} onclick={() => reply('TENTATIVE')}>Maybe</button>
            {/if}
            {#if !unanswered || unanswered.partstat === 'DECLINED'}
              <button type="button" aria-pressed={chosen === 'DECLINED'} disabled={busy} onclick={() => reply('DECLINED')}>Decline</button>
            {/if}
          </div>
        {/if}
        {#if !unanswered && view.add}<button type="button" class="pill" disabled={busy} onclick={add}>{view.add}</button>{/if}
        {#if !unanswered && view.remove}<button type="button" class="pill" disabled={busy} onclick={remove}>Remove from Calendar</button>{/if}
      </div>
    {/if}
    {#if !offline && !unverified && !loading && !checkFailed && view.needsSetup && inv.method !== 'CANCEL'}
      <p class="inv-meta">Set up a calendar (CalDAV) in Preferences to add events with one click.</p>
    {/if}
    {#if error}<p class="inv-error" role="alert">{error}</p>{/if}
    {#if info}<p class="inv-meta" role="status">{info}</p>{/if}
  </div>
</section>

{#if question && stored}
  <ConfirmDialog
    label={question.removes ? 'Remove this event from your calendar?' : 'Replace this event in your calendar?'}
    confirmLabel={question.answers ? (question.removes ? 'Decline and Remove' : 'Answer and Replace') : (question.removes ? 'Remove Event' : 'Replace Event')}
    onConfirm={question.go}
    onClose={() => { question = null }}
  >
    {#if stored.event}
      <p><strong>{stored.event.summary || '(untitled)'}</strong><br />{formatWhen(stored.event, localeFor($preferences.dateLocale))}</p>
    {/if}
    <p>{conflictText(inv, stored, sender)}</p>
  </ConfirmDialog>
{/if}

{#if repeat}
  <ConfirmDialog label="Send this answer again?" confirmLabel="Send again" onConfirm={repeat.go} onClose={() => { repeat = null }}>
    <p>{repeat.text}</p>
  </ConfirmDialog>
{/if}

<style>
  .invitation { display: flex; gap: 12px; margin: 0 0 12px; padding: 12px 14px; border-radius: 12px; background: var(--card-bg-color, rgba(128,128,128,.08)); border: 1px solid var(--color-border, rgba(128,128,128,.2)); }
  .inv-icon { flex: none; color: var(--color-accent); padding-top: 2px; }
  .inv-main { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .inv-title { margin: 0; font-size: 15px; font-weight: 700; color: var(--color-text); }
  .inv-when { margin: 0; font-size: 13px; color: var(--color-text); }
  .inv-meta, .inv-status { margin: 0; font-size: 12px; color: var(--color-text-secondary); }
  .inv-status { font-weight: 600; }
  .inv-error { margin: 0; font-size: 12px; color: var(--error-color, #c01c28); }
  .inv-warning { margin: 0; font-size: 12px; font-weight: 600; color: var(--color-warn); }
  .inv-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
  .linked { display: inline-flex; }
  .linked button, .pill { min-height: 30px; padding: 0 14px; border: 1px solid var(--color-border, rgba(128,128,128,.3)); background: var(--button-bg-color, rgba(128,128,128,.1)); color: var(--color-text); font: inherit; font-size: 13px; cursor: pointer; }
  .linked button { border-radius: 0; margin-left: -1px; }
  .linked button:first-child { border-radius: 8px 0 0 8px; margin-left: 0; }
  .linked button:last-child { border-radius: 0 8px 8px 0; }
  .linked button[aria-pressed='true'] { background: var(--color-accent); color: var(--color-on-accent, #fff); border-color: var(--color-accent); }
  .pill { border-radius: 8px; }
  .linked button:disabled, .pill:disabled { opacity: .6; cursor: default; }
  .linked button:not(:disabled):hover, .pill:not(:disabled):hover { filter: brightness(.95); }
</style>
