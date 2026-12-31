<script lang="ts">
  import JoinMeeting from './JoinMeeting.svelte'
  import type { Meeting } from '../lib/meeting'
  import { exportCollection, exportFileName } from '../lib/davExport'
  import { onMount } from 'svelte'
  import { CalendarAPI, DefaultsAPI, SubscriptionAPI, type CalSubscription } from '../api'
  import Subscriptions from './Subscriptions.svelte'
  import SubscribedEvent from './SubscribedEvent.svelte'
  import { pickCollection } from '../lib/invitation'
  import { eventToICS } from '../lib/vcf'
  import { patchEventICS, needsSeriesReview, masterStartInfo, masterStartLocalDate, weeklyStartMismatch, reminderOf, setReminder, type Reminder, hasOverride, dragRefusal, addOverride, removeOccurrence, addAttendees, parseAttendee } from '../lib/icsPatch'
  import { splitRecipients } from '../lib/recipients'
  import { focusOnMount } from './attach'
  import { askNotificationPermission } from '../lib/newMailNotify'
  import { remindersChanged, forgetReminders } from '../lib/reminders'
  import { reminderChoices, reminderFor } from '../lib/reminderChoices'
  import {
    defaultRepeat, parseRRule, buildRRule, repeatProblem, weekdayOf, weekdayName, WEEKDAYS,
    type Repeat, type Freq, type RuleContext, type Weekday
  } from '../lib/rrule'
  import { browserZone } from '../lib/tz'
  import { loadSelection, saveSelection, STORAGE_KEY } from '../lib/calSelection'
  import {
    fmtISODate, eventOnDay, timeLabel, icsToLocalParts, localToIcsUtc, dateToIcsDate,
    weekDays, monthGrid, isAllDay, eventRange
  , yearGrid, yearBars, AGENDA_DAYS } from '../lib/calendarView'
  import RecipientAutocomplete from './RecipientAutocomplete.svelte'
  import Icon from './Icon.svelte'
  import TimeGrid from './TimeGrid.svelte'
  import { shiftedTimes, dayDiff, DRAG_THRESHOLD_PX, type Shift } from '../lib/dragEvent'
  import Agenda from './Agenda.svelte'
  import { QUEUED_NOTE } from '../lib/messageActions'

  let { showToast } = $props()

  interface Cal { uri: string; name: string; color?: string }
  interface Ev {
    uid: string; summary: string; start: string; end?: string; allDay?: boolean
    location?: string; meeting?: Meeting; description?: string; attendees?: string[]
    calendar: string; href?: string; recurring?: boolean; rrule?: string; recurrenceId?: string
    ics?: string; etag?: string; draftRevision?: string; readOnly?: boolean
  }
  let calendars = $state<Cal[]>([])
  let configured = $state(true)
  let selectedCals = $state<string[]>([])
  let loadedEvents = $state<Ev[]>([])
  let changing = $state<Ev | null>(null)
  const events = $derived(changing ? withoutResource(loadedEvents, changing) : loadedEvents)

  function withoutResource(items: Ev[], old: Ev) {
    return items.filter(ev => ev.calendar !== old.calendar || (old.href ? ev.href !== old.href : ev.uid !== old.uid))
  }

  function retire(old: Ev) {
    loadedEvents = withoutResource(loadedEvents, old)
    changing = null
  }
  const HIDDEN_SUBS_KEY = 'leoposta:hiddenSubscriptions'
  const SUB = 'subscription:'
  let subscriptions = $state<CalSubscription[]>([])
  let hiddenSubs = $state<string[]>(readHiddenSubs())
  let subsError = $state('')
  let subsNotes = $state<string[]>([])
  let listError = ''
  let viewing = $state<Ev | null>(null)
  let shownSubs = $derived(subscriptions.filter((s) => !hiddenSubs.includes(s.id)))

  function readHiddenSubs(): string[] {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(HIDDEN_SUBS_KEY) ?? '[]')
      return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []
    } catch (e) {
      console.warn('[leoposta] hidden subscriptions:', e)
      return []
    }
  }

  function setHiddenSubs(ids: string[]) {
    hiddenSubs = ids
    localStorage.setItem(HIDDEN_SUBS_KEY, JSON.stringify(ids))
  }

  function toggleSub(id: string) {
    setHiddenSubs(hiddenSubs.includes(id) ? hiddenSubs.filter((x) => x !== id) : [...hiddenSubs, id])
    loadEvents()
  }

  async function loadSubscriptions() {
    try {
      subscriptions = await SubscriptionAPI.list()
      subsError = ''
    } catch (e) { subsError = e instanceof Error ? e.message : String(e) }
  }

  async function subscriptionsChanged() {
    await loadSubscriptions()
    await loadEvents()
  }
  let viewDate = $state(new Date())
  type ViewMode = 'month' | 'week' | 'day' | 'agenda' | 'year'
  const VIEWS: [ViewMode, string][] = [['month', 'Month'], ['week', 'Week'], ['day', 'Day'], ['agenda', 'Agenda'], ['year', 'Year']]
  let viewMode = $state<ViewMode>('month')
  let selectedKey = $state<string | null>(null)
  let loading = $state(false)
  let busy = $state(false)
  let err = $state('')
  let partialErrors = $state<string[]>([])
  const monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December']
  const weekdayNames = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun']

  let showEditor = $state(false)
  let editing = $state<Ev | null>(null)
  function needsReview(ev: Ev) {
    return (ev.recurring && !ev.rrule) || !!(ev.ics && needsSeriesReview(ev.ics, ev.uid))
  }
  const protectedSeries = $derived(editing && needsReview(editing))

  let fSummary = $state('')
  let fStart = $state('')
  let fTime = $state('')
  let fEnd = $state('')
  let fEndTime = $state('')
  let fLocation = $state('')
  let fDescription = $state('')
  let fReminder = $state<Reminder>('')
  let initialReminder = $state<Reminder>('')
  let fAllDay = $state(false)
  let fAttendees = $state('')
  let fTargetCal = $state<string>('')
  let fFreq = $state<Freq | 'CUSTOM'>('NONE')
  let fRepeat = $state<Repeat>(defaultRepeat(''))
  let fCustomRule = $state('')
  let initialRepeat: Repeat | 'CUSTOM' | null = null
  let lastStart = ''
  let lastTime = ''
  let onlyThis = $state(false)
  let scope = $state<'all' | 'one'>('all')
  let oneOfSeries = $derived(scope === 'one' && !onlyThis)
  let single = $derived(onlyThis || oneOfSeries)
  let saving = $state(false)
  let session = 0
  let opener: HTMLElement | null = null
  let pressedBackdrop = false
  let panel = $state<HTMLElement>()
  let seriesAnchor = $state<{ series: string, opened: string } | null>(null)
  let anchorDate = $derived.by(() => {
    if (!seriesAnchor || !/^\d{4}-\d{2}-\d{2}$/.test(fStart)) return fStart
    const day = (s: string) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) }
    const t = new Date(day(seriesAnchor.series) + day(fStart) - day(seriesAnchor.opened))
    return t.toISOString().slice(0, 10)
  })
  const unitNames: Record<string, [string, string]> = { DAILY: ['day', 'days'], WEEKLY: ['week', 'weeks'], MONTHLY: ['month', 'months'], YEARLY: ['year', 'years'] }
  const shortDay = (d: Weekday) => weekdayName(d).slice(0, 3)

  const evKey = (ev: Ev) => `${ev.calendar}|${ev.uid}|${ev.recurrenceId || ev.start}`

  let firstSel = $derived(calendars.find(c => selectedCals.includes(c.uri)) || null)

  function visibleRange(): { start: Date, end: Date } {
    if (viewMode === 'week') {
      const days = weekDays(viewDate)
      return { start: days[0], end: days[6] }
    }
    if (viewMode === 'day') return { start: viewDate, end: viewDate }
    if (viewMode === 'agenda') return { start: viewDate, end: new Date(viewDate.getFullYear(), viewDate.getMonth(), viewDate.getDate() + AGENDA_DAYS - 1) }
    if (viewMode === 'year') return { start: new Date(viewDate.getFullYear(), 0, 1), end: new Date(viewDate.getFullYear(), 11, 31) }
    const cells = monthGrid(viewDate)
    return { start: cells[0].date, end: cells[cells.length - 1].date }
  }

  let calendarsLoaded = false
  let pendingCreate: { date: string, time?: string } | null = null

  function createOn(date: string, time?: string) {
    if (showEditor) return
    if (calendars.length) openCreate(date, time)
    else if (!calendarsLoaded) pendingCreate = { date, time }
  }

  let defaultCal = $state('')
  let offlineCopy = $state(false)

  async function loadCalendars() {
    err = listError = ''
    const subscribed = loadSubscriptions()
    try {
      const [data, defaults] = await Promise.all([CalendarAPI.calendars(), DefaultsAPI.get().catch(() => ({ calendar: '' }))])
      configured = data.configured
      offlineCopy = data.offline
      calendars = data.calendars || []
      defaultCal = defaults.calendar
      selectedCals = loadSelection(localStorage, STORAGE_KEY, calendars)
    } catch (e) { err = listError = e instanceof Error ? e.message : String(e); calendars = []; selectedCals = [] }
    await subscribed
    calendarsLoaded = true
    const wanted = pendingCreate
    pendingCreate = null
    if (wanted && calendars.length && !showEditor) openCreate(wanted.date, wanted.time)
  }

  async function reload() {
    await loadCalendars()
    if (!err || shownSubs.length) await loadEvents()
  }

  function toggleCal(uri: string) {
    const next = selectedCals.includes(uri) ? selectedCals.filter(u => u !== uri) : [...selectedCals, uri]
    selectedCals = next
    saveSelection(localStorage, STORAGE_KEY, calendars, next)
    loadEvents()
  }
  function selectAll() {
    selectedCals = calendars.map(c => c.uri)
    saveSelection(localStorage, STORAGE_KEY, calendars, selectedCals)
    setHiddenSubs([])
    loadEvents()
  }
  function selectNone() {
    selectedCals = []
    saveSelection(localStorage, STORAGE_KEY, calendars, selectedCals)
    setHiddenSubs(subscriptions.map((s) => s.id))
    loadEvents()
  }

  let loadSeq = 0
  async function loadEvents() {
    const seq = ++loadSeq
    const sources = [...selectedCals, ...shownSubs.map((s) => SUB + s.id)]
    if (!sources.length) { loadedEvents = []; partialErrors = []; subsNotes = []; err = listError; return }
    const r = visibleRange()
    const s = fmtISODate(new Date(r.start.getFullYear(), r.start.getMonth(), r.start.getDate() - 1))
    const e = fmtISODate(new Date(r.end.getFullYear(), r.end.getMonth(), r.end.getDate() + 1))
    loading = true
    try {
      const results = await Promise.allSettled(sources.map(async (uri): Promise<{ events?: Omit<Ev, 'calendar'>[], offline?: boolean, warning?: string }> => {
        if (!uri.startsWith(SUB)) return CalendarAPI.events(uri, s, e)
        const answer = await SubscriptionAPI.events(uri.slice(SUB.length), s, e)
        return { warning: answer.warning, events: (answer.events || []).map((ev) => ({ ...ev, readOnly: true })) }
      }))
      if (seq !== loadSeq) return
      const errors: string[] = []
      const notes: string[] = []
      const byKey = new Map<string, Ev>()
      results.forEach((res, i) => {
        if (res.status === 'rejected') { errors.push(String((res.reason && res.reason.message) || res.reason)); return }
        if (res.value.warning) notes.push(res.value.warning)
        for (const ev of (res.value.events || [])) {
          const full: Ev = { ...ev, calendar: ('calendar' in ev && typeof ev.calendar === 'string' && ev.calendar) || sources[i] }
          if (!byKey.has(evKey(full))) byKey.set(evKey(full), full)
        }
      })
      partialErrors = errors
      subsNotes = notes
      offlineCopy = results.some((res) => res.status === 'fulfilled' && res.value.offline === true)
      loadedEvents = Array.from(byKey.values())
      const allFailed = results.every((res) => res.status === 'rejected')
      err = allFailed ? errors[0] : listError
    } finally { if (seq === loadSeq) loading = false }
  }

  const yearBarList = $derived(viewMode === 'year' ? yearBars(events, viewDate.getFullYear()) : [])
  const barDays = $derived(new Set(yearBarList.flatMap((b) => Array.from({ length: b.endDay - b.startDay + 1 }, (_, k) => `${b.month}|${b.startDay + k}`))))
  const barOwn = $derived(new Set(yearBarList.flatMap((b) => Array.from({ length: b.endDay - b.startDay + 1 }, (_, k) => `${evKey(b.ev)}|${b.month}|${b.startDay + k}`))))

  function eventsForDay(dateStr: string): Ev[] {
    return events
      .filter(ev => eventOnDay(ev, dateStr))
      .sort((a, b) => (isAllDay(a) === isAllDay(b) ? (eventRange(a)?.start.getTime() ?? 0) - (eventRange(b)?.start.getTime() ?? 0) : isAllDay(a) ? -1 : 1))
  }

  const stepDays: Partial<Record<ViewMode, number>> = { week: 7, day: 1, agenda: AGENDA_DAYS }
  const stepNames: Record<ViewMode, string> = { month: 'month', week: 'week', day: 'day', agenda: '30 days', year: 'year' }

  function shift(delta: number) {
    const days = stepDays[viewMode]
    viewDate = days
      ? new Date(viewDate.getFullYear(), viewDate.getMonth(), viewDate.getDate() + days * delta)
      : viewMode === 'year'
        ? new Date(viewDate.getFullYear() + delta, 0, 1)
        : new Date(viewDate.getFullYear(), viewDate.getMonth() + delta, 1)
    loadEvents()
  }
  function goToday() { viewDate = new Date(); loadEvents() }
  const LIST_KEY = 'leoposta:calendarList'
  let listHidden = $state(localStorage.getItem(LIST_KEY) === 'hidden')
  function toggleList() {
    listHidden = !listHidden
    if (listHidden) localStorage.setItem(LIST_KEY, 'hidden')
    else localStorage.removeItem(LIST_KEY)
  }

  function setMode(m: ViewMode) { if (viewMode !== m) { viewMode = m; loadEvents() } }

  function title(): string {
    if (viewMode === 'year') return String(viewDate.getFullYear())
    if (viewMode === 'month') return `${monthNames[viewDate.getMonth()]} ${viewDate.getFullYear()}`
    if (viewMode === 'day') return `${viewDate.toLocaleDateString('en-US', { weekday: 'long' })}, ${viewDate.getDate()} ${monthNames[viewDate.getMonth()]} ${viewDate.getFullYear()}`
    const r = visibleRange()
    const d = viewMode === 'agenda' ? [r.start, r.end] : weekDays(viewDate)
    const f = (x: Date) => `${x.getDate()} ${monthNames[x.getMonth()].slice(0, 3)}`
    const last = d[d.length - 1]
    return `${f(d[0])} – ${f(last)} ${last.getFullYear()}`
  }

  function openCreate(dateStr?: string, time = '09:00') {
    editing = null
    fSummary = ''
    fStart = dateStr || fmtISODate(viewDate)
    const hour = Number(time.slice(0, 2))
    fEnd = fStart
    fTime = time
    fEndTime = hour === 23 ? '23:59' : `${String(hour + 1).padStart(2, '0')}${time.slice(2)}`
    fLocation = ''
    fDescription = ''
    fReminder = initialReminder = ''
    fAllDay = false
    fAttendees = ''
    fTargetCal = pickCollection(calendars, defaultCal, firstSel?.uri)
    fRepeat = defaultRepeat(fStart)
    fFreq = 'NONE'
    fCustomRule = ''
    initialRepeat = null
    lastStart = fStart
    lastTime = fTime
    onlyThis = false
    scope = 'all'
    seriesAnchor = null
    startSession()
  }

  function startSession() {
    session++
    if (!showEditor) opener = document.activeElement as HTMLElement | null
    showEditor = true
  }

  function dismiss() {
    showEditor = false
    editing = null
    const back = opener
    if (back?.isConnected && back !== document.body) back.focus()
  }

  function closeEditor() {
    if (!saving) dismiss()
  }

  function openEdit(ev: Ev) {
    if (ev.readOnly) { viewing = ev; return }
    editing = ev
    fSummary = ev.summary || ''
    fAllDay = isAllDay(ev)
    const s = icsToLocalParts(ev.start)
    fStart = s.date
    fTime = s.time
    if (fAllDay) {
      const r = eventRange(ev)
      fEnd = r ? fmtISODate(new Date(r.end.getFullYear(), r.end.getMonth(), r.end.getDate() - 1)) : fStart
      if (fEnd < fStart) fEnd = fStart
      fTime = '09:00'
      fEndTime = '10:00'
    } else {
      const e = icsToLocalParts(ev.end || ev.start)
      fEnd = e.date || fStart
      fEndTime = e.time || fTime
    }
    fLocation = ev.location || ''
    fDescription = ev.description || ''
    fReminder = initialReminder = ev.ics ? reminderOf(ev.ics, ev.uid, ev.recurrenceId) : ''
    fAttendees = ev.attendees?.join(', ') || ''
    fTargetCal = ev.calendar
    scope = 'all'
    onlyThis = !!(ev.recurrenceId && ev.ics && hasOverride(ev.ics, ev.uid, ev.recurrenceId))
    const series = ev.recurring && ev.ics && !onlyThis ? masterStartLocalDate(ev.ics, ev.uid) : null
    seriesAnchor = series ? { series, opened: fStart } : null
    const parsed = parseRRule(ev.recurring ? ev.rrule : '', series || fStart, ruleContext(ev))
    fCustomRule = parsed.kind === 'custom' ? parsed.rrule : ''
    fRepeat = parsed.kind === 'simple' ? parsed.repeat : defaultRepeat(fStart)
    fFreq = parsed.kind === 'custom' ? 'CUSTOM' : fRepeat.freq
    initialRepeat = parsed.kind === 'custom' ? 'CUSTOM' : { ...fRepeat, byDay: [...fRepeat.byDay] }
    lastStart = fStart
    lastTime = fTime
    startSession()
  }

  function ruleContext(ev: Ev | null): RuleContext {
    const info = ev?.ics ? masterStartInfo(ev.ics, ev.uid) : null
    if (info && info.kind === 'local') return { allDay: fAllDay, zone: info.tzid }
    return { allDay: fAllDay, zone: browserZone() }
  }

  const HOUR = 3_600_000
  const DATE = /^\d{4}-\d{2}-\d{2}$/

  function wallClock(date: string, time: string): number {
    const [y, m, d] = date.split('-').map(Number)
    const [h, mi] = time.split(':').map(Number)
    const t = new Date(0)
    t.setUTCFullYear(y, m - 1, d)
    t.setUTCHours(h, mi, 0, 0)
    return t.getTime()
  }

  function onStartChange() {
    const time = fTime || lastTime
    if (DATE.test(fStart) && DATE.test(lastStart)) {
      const timed = !fAllDay && !!time && !!lastTime
      const from = wallClock(lastStart, timed ? lastTime : '00:00')
      const to = wallClock(fStart, timed ? time : '00:00')
      const end = wallClock(fEnd || lastStart, timed ? fEndTime || lastTime : '00:00')
      const length = end >= from ? end - from : timed ? HOUR : 0
      const next = new Date(to + length).toISOString()
      fEnd = next.slice(0, 10)
      if (timed) fEndTime = next.slice(11, 16)
      const ownUntil = typeof initialRepeat === 'object' && initialRepeat?.end === 'until'
      if (!ownUntil && fRepeat.until === defaultRepeat(lastStart).until) fRepeat.until = defaultRepeat(fStart).until
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(fStart) && /^\d{4}-\d{2}-\d{2}$/.test(lastStart) &&
        fRepeat.byDay.length === 1 && fRepeat.byDay[0] === weekdayOf(lastStart)) {
      fRepeat.byDay = [weekdayOf(fStart)]
    }
    if (fStart) lastStart = fStart
    if (fTime) lastTime = fTime
  }

  function toggleDay(d: Weekday) {
    fRepeat.byDay = fRepeat.byDay.includes(d) ? fRepeat.byDay.filter(x => x !== d) : WEEKDAYS.filter(x => x === d || fRepeat.byDay.includes(x))
  }

  function editorRule(ctx: RuleContext): string | null | undefined {
    if (fFreq === 'CUSTOM') return undefined
    const now = buildRRule({ ...fRepeat, freq: fFreq }, ctx)
    if (initialRepeat === null) return now
    if (initialRepeat !== 'CUSTOM' && buildRRule(initialRepeat, ctx) === now) return undefined
    return now
  }

  function editorTimes(): { start: string, end: string } | string {
    if (!fStart) return 'Pick a start date'
    if (fAllDay) {
      const endDate = fEnd && fEnd >= fStart ? fEnd : fStart
      return { start: dateToIcsDate(fStart), end: dateToIcsDate(endDate, 1) }
    }
    const start = localToIcsUtc(fStart, fTime || '09:00')
    const end = localToIcsUtc(fEnd || fStart, fEndTime || fTime || '10:00')
    if (end < start) return 'The event ends before it starts'
    return { start, end }
  }

  function tickCalendar(uri: string) {
    if (selectedCals.includes(uri)) return
    selectedCals = [...selectedCals, uri]
    saveSelection(localStorage, STORAGE_KEY, calendars, selectedCals)
  }

  async function saveEvent() {
    if (protectedSeries) return
    if (busy) return
    const targetUri = oneOfSeries && editing ? editing.calendar : fTargetCal || firstSel?.uri || calendars[0]?.uri
    if (!targetUri) { showToast('No calendar to save to'); return }
    if (!fSummary.trim() && !fDescription.trim()) { showToast('Add a title or description'); return }
    const times = editorTimes()
    if (typeof times === 'string') { showToast(times); return }
    const orig = editing
    if (fFreq !== 'CUSTOM' && !single) {
      const problem = repeatProblem({ ...fRepeat, freq: fFreq }, fStart)
      if (problem) { showToast(problem); return }
    }
    const ctx = ruleContext(orig)
    const rrule = single ? undefined : editorRule(ctx)
    const attendees = splitRecipients(fAttendees)
    const invalid = attendees.find(a => !/^[^\s@<>]+@[^\s@<>]+$/.test(parseAttendee(a).address))
    if (invalid) { showToast(`"${invalid}" is not an email address`, 5000); return }
    const own = session
    try {
      busy = true
      saving = true
      const uid = orig?.uid || ('leoposta-' + crypto.randomUUID())
      const source = oneOfSeries && orig?.ics && orig.recurrenceId ? addOverride(orig.ics, orig.uid, orig.recurrenceId) : orig?.ics
      if (oneOfSeries && !source) { showToast('This date cannot be changed on its own', 5000); return }
      const patched = orig && source ? patchEventICS(source, orig.uid, {
        summary: fSummary, location: fLocation, description: fDescription, attendees, allDay: fAllDay,
        occurrenceStart: orig.start, start: times.start, end: times.end,
        rrule, zone: browserZone(), recurrenceId: orig.recurrenceId
      }) : null
      const newRule = rrule === undefined ? (orig?.recurring ? orig.rrule : undefined) : (rrule ?? undefined)
      const zoned = !patched && !fAllDay && !!newRule
      const wall = (date: string, time: string) => `${date.replace(/-/g, '')}T${(time || '00:00').replace(':', '')}00`
      const written = patched ?? addAttendees(eventToICS({
        summary: fSummary,
        start: zoned ? wall(fStart, fTime || '09:00') : times.start,
        end: zoned ? wall(fEnd || fStart, fEndTime || fTime || '10:00') : times.end,
        location: fLocation, description: fDescription, allDay: fAllDay,
        rrule: newRule,
        tzid: zoned ? browserZone() : undefined
      }, uid), attendees)
      const ics = fReminder === 'keep' || (patched && fReminder === initialReminder) ? written : setReminder(written, uid, fReminder, single ? orig?.recurrenceId : undefined)
      if (fReminder !== '' && fReminder !== initialReminder) void askNotificationPermission().catch((e: unknown) => console.warn('[leoposta] notification permission:', e))
      const off = rrule ? weeklyStartMismatch(ics, uid) : null
      if (off) {
        const day = weekdayName(off as Weekday)
        showToast(`The series starts on a ${day}: add ${day} to the repeat days or move the start`, 5000)
        return
      }
      const moved = !!orig && orig.calendar !== targetUri
      const moveSource = moved && orig?.href ? { calendar: orig.calendar, etag: orig.etag } : undefined
      const saved = await CalendarAPI.saveEvent(targetUri, ics, uid, orig && !moved ? orig.href : undefined,
        moved ? undefined : orig?.etag, moved ? orig?.href : undefined, moveSource, orig?.draftRevision)
      if (moved && orig && !(saved?.queued && saved.sourceQueued)) {
        await CalendarAPI.deleteEvent(orig.calendar, orig.uid, orig.href, true, orig.etag, orig.draftRevision)
      }
      if (orig) retire(orig)
      tickCalendar(targetUri)
      if (own === session) dismiss()
      saving = false
      remindersChanged.update((n) => n + 1)
      await loadEvents()
      showToast(saved?.queued === true ? QUEUED_NOTE : orig ? 'Event updated' : 'Event created')
    } catch (e) { showToast(e instanceof Error ? e.message : String(e), 5000) } finally {
      busy = false
      saving = false
      if (showEditor && !panel?.contains(document.activeElement)) panel?.focus()
    }
  }

  async function deleteEvent(ev: Ev, one = false) {
    if (busy) { showToast('Wait for the current calendar operation to finish'); return }
    if (editing !== ev && !events.includes(ev)) return
    const without = one && ev.ics && ev.recurrenceId ? removeOccurrence(ev.ics, ev.uid, ev.recurrenceId) : null
    if (one && !without) { showToast('This date cannot be deleted on its own', 5000); return }
    if (!confirm(one ? 'Delete only this date?' : (ev.recurring || needsReview(ev)) ? 'Delete this event and all its repetitions?' : 'Delete this event?')) return
    const own = showEditor && editing === ev ? session : null
    try {
      busy = true
      if (own !== null) saving = true
      changing = ev
      const removed = without ? await CalendarAPI.saveEvent(ev.calendar, without, ev.uid, ev.href, ev.etag, undefined, undefined, ev.draftRevision) : await CalendarAPI.deleteEvent(ev.calendar, ev.uid, ev.href, false, ev.etag, ev.draftRevision)
      retire(ev)
      selectedKey = null
      if (own === session) dismiss()
      if (own !== null) saving = false
      await loadEvents()
      forgetReminders(ev.uid)
      remindersChanged.update((n) => n + 1)
      showToast(removed?.queued === true ? QUEUED_NOTE : 'Event deleted')
    } catch (e) { showToast(e instanceof Error ? e.message : String(e), 5000); if (without) await loadEvents() } finally { changing = null; busy = false; if (own !== null) saving = false }
  }

  async function shiftEvent(ev: Ev, shift: Shift) {
    const times = shiftedTimes(ev, shift)
    if (ev.readOnly || !times || showEditor || !events.includes(ev)) return
    if (busy) { showToast('Wait for the current calendar operation to finish'); return }
    const refused = ev.ics ? dragRefusal(ev.ics) : 'This event cannot be moved'
    if (refused || !ev.ics) { showToast(refused ?? 'This event cannot be moved', 5000); return }
    const single = !!(ev.recurring && ev.recurrenceId)
    const source = single ? addOverride(ev.ics, ev.uid, ev.recurrenceId!) : ev.recurring ? null : ev.ics
    const patched = source && patchEventICS(source, ev.uid, {
      summary: '', location: '', description: '', timesOnly: true, allDay: times.allDay,
      occurrenceStart: ev.start, start: times.start, end: times.end, zone: browserZone(), recurrenceId: ev.recurrenceId
    })
    if (!patched) { showToast('This event cannot be moved', 5000); return }
    if (single && !confirm(`${shift.mode === 'resize' ? 'Change the length of' : 'Move'} only this date of the repeating event?`)) return
    try {
      busy = true
      changing = ev
      const saved = await CalendarAPI.saveEvent(ev.calendar, patched, ev.uid, ev.href, ev.etag, undefined, undefined, ev.draftRevision)
      retire(ev)
      remindersChanged.update((n) => n + 1)
      await loadEvents()
      showToast(saved?.queued === true ? QUEUED_NOTE : 'Event updated')
    } catch (e) { showToast(e instanceof Error ? e.message : String(e), 5000); await loadEvents() } finally { changing = null; busy = false }
  }

  let cellDrag: { key: string, from: string, x: number, y: number } | null = null
  let cellDragged = false

  function chipDown(e: PointerEvent, ev: Ev, from: string) {
    cellDrag = null
    if (ev.readOnly || e.button !== 0 || e.pointerType !== 'mouse') return
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    cellDrag = { key: evKey(ev), from, x: e.clientX, y: e.clientY }
  }

  function chipUp(e: PointerEvent, ev: Ev) {
    const d = cellDrag
    cellDrag = null
    if (!d || d.key !== evKey(ev) || Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD_PX) return
    cellDragged = true
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.cell[data-date]')?.dataset.date
    if (over) shiftEvent(ev, { days: dayDiff(d.from, over), minutes: 0, mode: 'move' })
  }

  function chipClick(ev: Ev) {
    if (!cellDragged) openFromView(ev)
    cellDragged = false
  }

  async function exportIcs(cal: { uri: string, name: string }) {
    try {
      busy = true
      const note = await exportCollection(() => CalendarAPI.exportICS(cal.uri), exportFileName(cal.name, 'ics'))
      if (note) showToast(note, 4000)
    } catch (e) { showToast(e instanceof Error ? e.message : String(e), 5000) } finally { busy = false }
  }

  function handleImportIcs(file: File) {
    const target = pickCollection(calendars, defaultCal, firstSel?.uri)
    if (!target) { showToast('No calendar to import into'); return }
    const reader = new FileReader()
    reader.onload = async () => {
      try {
        busy = true
        const r = await CalendarAPI.importICS(target, String(reader.result || ''))
        if (r.imported) { tickCalendar(target); remindersChanged.update((n) => n + 1) }
        await loadEvents()
        const failed = r.failed?.length ? `, ${r.failed.length} rejected` : ''
        showToast(`Imported ${r.imported} of ${r.total} event(s)${failed}`, failed ? 6000 : 3000)
      } catch (e) { showToast(e instanceof Error ? e.message : String(e), 5000) } finally { busy = false }
    }
    reader.onerror = () => showToast('Could not read the file', 5000)
    reader.readAsText(file)
  }

  function importIcsInput(e: Event) {
    const input = e.target as HTMLInputElement
    const file = input.files?.[0]
    if (file) handleImportIcs(file)
    input.value = ''
  }

  async function openFromView(ev: Ev) {
    if (showEditor || !events.includes(ev)) return
    const key = evKey(ev)
    selectedKey = key
    if (!ev.draftRevision || ev.etag) {
      openEdit(ev)
      return
    }
    const before = session
    const pending = loadEvents()
    const request = loadSeq
    await pending
    if (session !== before || request !== loadSeq || selectedKey !== key || showEditor || viewing || busy) return
    const current = events.find(item => item.calendar === ev.calendar && item.uid === ev.uid &&
      (item.recurrenceId || item.start) === (ev.recurrenceId || ev.start))
    if (current) openEdit(current)
    else showToast('This appointment changed or is unavailable. Refresh the calendar and open it again.', 5000)
  }

  function showDay(date: Date) {
    viewDate = date
    viewMode = 'week'
    loadEvents()
  }

  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])'

  function onEditorKey(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.key === 'Escape') {
      if (!e.defaultPrevented) { e.preventDefault(); closeEditor() }
      return
    }
    if (e.key !== 'Tab' || e.defaultPrevented) return
    const panel = e.currentTarget as HTMLElement
    const stops = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)]
    const first = stops[0]
    const last = stops[stops.length - 1]
    const active = document.activeElement
    if (e.shiftKey && (active === first || !stops.includes(active as HTMLElement))) { e.preventDefault(); last?.focus() }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first?.focus() }
  }

  function onTitleKey(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.isComposing) return
    e.preventDefault()
    saveEvent()
  }

  onMount(() => {
    reload()
    return () => { loadSeq++ }
  })
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape' && cellDrag) { cellDrag = null; cellDragged = true } if (e.key === 'Escape' && showEditor && !e.defaultPrevented) { e.preventDefault(); closeEditor() } }} />

<section class="calendar">
  {#if !listHidden || (!configured && !subscriptions.length)}
  <aside class="cal-side">
    <div class="cal-side-head">
      <h2>Calendars</h2>
      <button class="add-evt" onclick={() => openCreate()} disabled={!calendars.length}>+ New event</button>
    </div>
    <div class="cal-actions">
      <button class="cal-act" onclick={selectAll} disabled={!calendars.length && !subscriptions.length}>All</button>
      <button class="cal-act" onclick={selectNone} disabled={!selectedCals.length && !shownSubs.length}>None</button>
    </div>
    <div class="cal-list">
      {#each calendars as cal (cal.uri)}
        <div class="cal-row">
        <label class="cal-item" class:checked={selectedCals.includes(cal.uri)}>
          <input
            type="checkbox"
            checked={selectedCals.includes(cal.uri)}
            onchange={() => toggleCal(cal.uri)}
            aria-label={cal.name}
          />
          <span class="cal-dot" style="background:{cal.color || 'var(--color-accent)'}"></span>
          <span class="cal-name">{cal.name}</span>
        </label>
        <button type="button" class="cal-export" onclick={() => exportIcs(cal)} disabled={busy} aria-label={`Export ${cal.name} as .ics`} title="Export as .ics"><Icon name="download" /></button>
        </div>
      {/each}
      {#if calendars.length === 0 && configured && !err}<p class="empty">No calendars found on the server.</p>{/if}
      <Subscriptions {subscriptions} hidden={hiddenSubs} loadError={subsError} ontoggle={toggleSub} onchange={subscriptionsChanged} {showToast} />
    </div>
    <div class="cal-import">
      <label class="import-btn" class:disabled={busy || !calendars.length}>
        Import .ics
        <input class="vh" type="file" accept=".ics,text/calendar" onchange={importIcsInput} disabled={busy || !calendars.length} />
      </label>
    </div>
  </aside>
  {/if}
  <div class="cal-main">
    {#if !configured && !subscriptions.length}
      <div class="not-configured" data-testid="dav-not-configured">
        <h3>Calendar is not set up</h3>
        <p>This account has no CalDAV server. Add a CalDAV/CardDAV URL to the account in <b>Settings → Account</b> to see and edit your calendars here. You can also subscribe to a public calendar in the list on the left.</p>
      </div>
    {:else}
    <header class="cal-top">
      <button type="button" class="list-toggle" aria-label={listHidden ? 'Show calendars' : 'Hide calendars'} title={listHidden ? 'Show calendars' : 'Hide calendars'} aria-expanded={!listHidden} onclick={toggleList}><Icon name="sidebar" /></button>
      {#if listHidden}
        <button type="button" class="top-new" onclick={() => openCreate()} disabled={!calendars.length} aria-label="New event" title="New event"><Icon name="add" /></button>
      {/if}
      <div class="cal-nav">
        <button aria-label={`Previous ${stepNames[viewMode]}`} onclick={() => shift(-1)}><Icon name="back" /></button>
        <button onclick={goToday}>Today</button>
        <button aria-label={`Next ${stepNames[viewMode]}`} onclick={() => shift(1)}><Icon name="next" /></button>
        <h3 data-testid="cal-title">{title()}</h3>
      </div>
      <div class="cal-mode" role="group" aria-label="View">
        {#each VIEWS as [mode, label] (mode)}
          <button class:active={viewMode === mode} aria-pressed={viewMode === mode} onclick={() => setMode(mode)}>{label}</button>
        {/each}
      </div>
    </header>
    {#if offlineCopy}<p class="offline-copy" role="status">Offline — showing the copy on this computer</p>{/if}
    {#if err}
      <div class="cal-err" role="alert">
        <span>{err}</span>
        <button onclick={reload} disabled={loading}>Retry</button>
      </div>
    {/if}
    {#if !err && partialErrors.length}
      <div class="cal-warn">Could not load {partialErrors.length} calendar(s): {partialErrors[0]}</div>
    {/if}
    {#each subsNotes as note (note)}
      <div class="cal-warn" role="status">{note}</div>
    {/each}
    {#if listHidden && subsError}
      <div class="cal-err" role="alert">
        <span>{subsError}</span>
        <button onclick={subscriptionsChanged}>Retry</button>
      </div>
    {/if}
    {#if viewMode === 'year'}
    <div class="year" data-testid="year-view">
      <div class="year-head">
        <div class="year-day"></div>
        {#each monthNames as m (m)}<div class="year-month">{m.slice(0, 3)}</div>{/each}
      </div>
      <div class="year-body">
        {#each yearGrid(viewDate.getFullYear()) as row, i (i)}
          <div class="year-day" style:grid-row={i + 1} style:grid-column="1">{i + 1}</div>
          {#each row as cell, m (m)}
            {#if cell}
              {@const covered = barDays.has(`${m}|${i + 1}`)}
              {@const dayEvents = eventsForDay(cell.dateStr).filter((ev) => !barOwn.has(`${evKey(ev)}|${m}|${i + 1}`))}
              <div
                class="year-cell"
                role="presentation"
                class:weekend={cell.weekday === 0 || cell.weekday === 6}
                class:today={cell.dateStr === fmtISODate(new Date())}
                class:covered
                data-date={cell.dateStr}
                style:grid-row={i + 1}
                style:grid-column={m + 2}
                onclick={() => { if (calendars.length) openCreate(cell.dateStr) }}
              >
                <span class="year-wd">{'SMTWTFS'[cell.weekday]}</span>
                {#if covered}
                  {#if dayEvents.length > 0}<button type="button" class="year-more" title={dayEvents.map((e) => e.summary).join(', ')} aria-label={`Show all events on ${cell.dateStr}`} onclick={(e) => { e.stopPropagation(); showDay(cell.date) }}>+{dayEvents.length}</button>{/if}
                {:else}
                  {#each dayEvents.slice(0, 1) as ev (evKey(ev))}
                    <button
                      class="year-ev"
                      title={ev.summary}
                      onclick={(e) => { e.stopPropagation(); openFromView(ev) }}
                    >{ev.summary || '(untitled)'}</button>
                  {/each}
                  {#if dayEvents.length > 1}<button type="button" class="year-more" title={dayEvents.map((e) => e.summary).join(', ')} aria-label={`Show all events on ${cell.dateStr}`} onclick={(e) => { e.stopPropagation(); showDay(cell.date) }}>+{dayEvents.length - 1}</button>{/if}
                {/if}
              </div>
            {:else}
              <div class="year-cell none" style:grid-row={i + 1} style:grid-column={m + 2}></div>
            {/if}
          {/each}
        {/each}
        {#each yearBarList as bar (`${evKey(bar.ev)}|${bar.month}|${bar.startDay}`)}
          <button
            class="year-bar"
            data-testid="year-bar"
            title={bar.ev.summary || '(untitled)'}
            style:grid-column={bar.month + 2}
            style:grid-row={`${bar.startDay} / span ${bar.endDay - bar.startDay + 1}`}
            style:--lane={bar.lane}
            style:--lanes={bar.lanes}
            onclick={(e) => { e.stopPropagation(); openFromView(bar.ev) }}
          >{bar.ev.summary || '(untitled)'}</button>
        {/each}
      </div>
    </div>
    {:else if viewMode === 'week' || viewMode === 'day'}
      {#key title()}
        <TimeGrid days={viewMode === 'week' ? weekDays(viewDate) : [viewDate]} eventsFor={eventsForDay} keyOf={evKey} selected={selectedKey} onopen={openFromView} ondelete={(ev) => deleteEvent(ev)} oncreate={createOn} onshift={shiftEvent} creatable={configured} />
      {/key}
    {:else if viewMode === 'agenda'}
      <Agenda {events} {loading} failed={!!err} from={viewDate} keyOf={evKey} onopen={openFromView} />
    {:else}
    <div class="weekdays">
      {#each weekdayNames as wd, i}<div class="wd">{wd}</div>{/each}
    </div>
    <div class="grid" role="presentation" onpointerdowncapture={() => { cellDragged = false }}>
      {#each monthGrid(viewDate) as cell (cell.dateStr)}
        {@const dayEvents = eventsForDay(cell.dateStr)}
        <div
          class="cell"
          role="presentation"
          class:out={!cell.inMonth}
          class:today={cell.dateStr === fmtISODate(new Date())}
          data-date={cell.dateStr}
          onclick={() => { if (!cellDragged) createOn(cell.dateStr) }}
        >
          <div class="cell-head">
            <button type="button" class="daynum" aria-label={`New event on ${cell.dateStr}`} disabled={!configured}
              onclick={(e) => { e.stopPropagation(); createOn(cell.dateStr) }}>{cell.date.getDate()}</button>
          </div>
          {#if dayEvents.length > 0}
            <div class="chips">
              {#each dayEvents.slice(0, 3) as ev (evKey(ev))}
                <button
                  class="chip"
                  class:sel={selectedKey === evKey(ev)}
                  title={ev.summary}
                  onclick={(e) => { e.stopPropagation(); chipClick(ev) }}
                  onpointerdown={(e) => chipDown(e, ev, cell.dateStr)}
                  onpointerup={(e) => chipUp(e, ev)}
                  onpointercancel={() => { cellDrag = null }}
                  oncontextmenu={(e) => { e.preventDefault(); e.stopPropagation(); if (!ev.readOnly) deleteEvent(ev) }}
                >
                  {#if timeLabel(ev)}<span class="chip-time">{timeLabel(ev)}</span>{/if}{ev.summary || '(untitled)'}{#if ev.recurring}{' '}↻{/if}
                </button>
              {/each}
              {#if dayEvents.length > 3}<button type="button" class="more" aria-label={`Show all events on ${cell.dateStr}`} onclick={(e) => { e.stopPropagation(); showDay(cell.date) }}>+{dayEvents.length - 3} more</button>{/if}
            </div>
          {/if}
        </div>
      {/each}
    </div>
    {/if}
    {/if}
  </div>
  {#if viewing}
    <SubscribedEvent event={viewing} calendar={subscriptions.find((s) => SUB + s.id === viewing?.calendar)?.name ?? ''} onclose={() => { viewing = null }} />
  {/if}
  {#if showEditor}
    <div class="modal-back lp-backdrop" role="presentation" onmousedown={(e) => { pressedBackdrop = e.target === e.currentTarget }} onclick={(e) => { if (pressedBackdrop && e.target === e.currentTarget) closeEditor() }}>
      <div class="modal lp-dialog" role="dialog" aria-modal="true" aria-label={editing ? 'Edit event' : 'New event'} tabindex="-1" onkeydown={onEditorKey} bind:this={panel}>
        <h4>{editing ? 'Edit event' : 'New event'}</h4>
        {#if editing && protectedSeries}
          <p class="cal-target">{editing.summary || '(untitled)'} · {fStart} {fAllDay ? '' : fTime}</p>
          <p>This series has extra dates or exceptions. To change it, use a calendar that supports these dates.</p>
          <div class="actions">
            <button class="danger" disabled={busy} onclick={() => { if (editing) deleteEvent(editing) }}>Delete all dates</button>
            <span class="spacer"></span>
            <button class="ghost" disabled={saving} onclick={closeEditor}>Cancel</button>
          </div>
        {:else}
        {#if onlyThis}<p class="cal-target">This date of a repeating event was changed on its own: your edits apply to this date only.</p>
        {:else if editing?.recurring}
          <fieldset class="scope">
            <legend>This is a repeating event. Change:</legend>
            <label class="chk"><input type="radio" bind:group={scope} value="all" /> <span>All dates</span></label>
            <label class="chk"><input type="radio" bind:group={scope} value="one" /> <span>This date only</span></label>
          </fieldset>
        {/if}
        {#if editing?.meeting}<JoinMeeting meeting={editing.meeting} />{/if}
        {#if calendars.length}
          <label>
            <span>Target calendar</span>
            <select bind:value={fTargetCal} disabled={oneOfSeries}>
              {#each calendars as c (c.uri)}
                <option value={c.uri}>{c.name}</option>
              {/each}
            </select>
          </label>
        {/if}
        <label>
          <span>Title</span>
          <input type="text" bind:value={fSummary} placeholder="Event title" {@attach focusOnMount} onkeydown={onTitleKey} />
        </label>
        <label class="chk">
          <input type="checkbox" bind:checked={fAllDay} onchange={(e) => { fReminder = reminderFor(e.currentTarget.checked, fReminder) }} /> <span>All-day</span>
        </label>
        <div class="row">
          <label><span>Start</span><input type="date" bind:value={fStart} onchange={onStartChange} /></label>
          {#if !fAllDay}<label><span>Time</span><input type="time" bind:value={fTime} onchange={onStartChange} aria-label="Start time" /></label>{/if}
        </div>
        <div class="row">
          <label><span>End</span><input type="date" bind:value={fEnd} /></label>
          {#if !fAllDay}<label><span>Time</span><input type="time" bind:value={fEndTime} aria-label="End time" placeholder={fTime || '10:00'} /></label>{/if}
        </div>
        {#if !single}
        <div class="repeat" data-testid="repeat">
          <div class="row">
            <label>
              <span>Repeat</span>
              <select bind:value={fFreq} aria-label="Repeat">
                <option value="NONE">Never</option>
                <option value="DAILY">Daily</option>
                <option value="WEEKLY">Weekly</option>
                <option value="MONTHLY">Monthly{anchorDate ? ` (day ${Number(anchorDate.slice(8, 10))})` : ''}</option>
                <option value="YEARLY">Yearly{anchorDate ? ` (${Number(anchorDate.slice(8, 10))} ${monthNames[Number(anchorDate.slice(5, 7)) - 1]?.slice(0, 3) ?? ''})` : ''}</option>
                {#if fCustomRule}<option value="CUSTOM">Custom repeat</option>{/if}
              </select>
            </label>
            {#if fFreq !== 'NONE' && fFreq !== 'CUSTOM'}
              <label class="every">
                <span>Every</span>
                <span class="inline">
                  <input type="number" min="1" max="999" step="1" bind:value={fRepeat.interval} aria-label="Repeat every" />
                  <span class="unit">{unitNames[fFreq][fRepeat.interval === 1 ? 0 : 1]}</span>
                </span>
              </label>
            {/if}
          </div>
          {#if fFreq === 'WEEKLY'}
            <fieldset class="days">
              <legend>Repeat on</legend>
              {#each WEEKDAYS as d (d)}
                <label class="day" class:on={fRepeat.byDay.includes(d)}>
                  <input type="checkbox" checked={fRepeat.byDay.includes(d)} onchange={() => toggleDay(d)} aria-label={weekdayName(d)} />
                  <span aria-hidden="true">{shortDay(d)}</span>
                </label>
              {/each}
            </fieldset>
          {/if}
          {#if fFreq !== 'NONE' && fFreq !== 'CUSTOM'}
            <div class="row">
              <label>
                <span>Ends</span>
                <select bind:value={fRepeat.end} aria-label="Ends">
                  <option value="never">Never</option>
                  <option value="count">After a number of times</option>
                  <option value="until">On a date</option>
                </select>
              </label>
              {#if fRepeat.end === 'count'}
                <label><span>Occurrences</span><input type="number" min="1" max="9999" step="1" bind:value={fRepeat.count} /></label>
              {:else if fRepeat.end === 'until'}
                <label><span>Repeat until</span><input type="date" bind:value={fRepeat.until} min={fStart} /></label>
              {/if}
            </div>
          {/if}
          {#if fFreq === 'CUSTOM'}
            <p class="custom-rule" data-testid="custom-repeat">Custom repeat <code>{fCustomRule}</code> is kept as it is. Pick another option to replace it.</p>
          {/if}
        </div>
        {/if}
        <label><span>Location</span><input type="text" bind:value={fLocation} /></label>
        <label>
          <span>Attendees</span>
          <RecipientAutocomplete bind:value={fAttendees} placeholder="alice@example.com, bob@example.com" />
        </label>
        <label><span>Description</span><textarea bind:value={fDescription} rows="3"></textarea></label>
        <label>
          <span>Reminder</span>
          <select bind:value={fReminder}>
            {#each reminderChoices(fAllDay, initialReminder) as choice (choice.value)}<option value={choice.value}>{choice.label}</option>{/each}
          </select>
        </label>
        <div class="actions">
          {#if editing?.recurring && editing.recurrenceId && editing.ics && masterStartInfo(editing.ics, editing.uid)}
            <button class="danger" disabled={busy} onclick={() => { if (editing) deleteEvent(editing, true) }}>Delete this date</button>
            <button class="danger" disabled={busy} onclick={() => { if (editing) deleteEvent(editing) }}>Delete all dates</button>
          {:else if editing}<button class="danger" disabled={busy} onclick={() => { if (editing) deleteEvent(editing) }}>Delete</button>{/if}
          <span class="spacer"></span>
          <button class="ghost" disabled={saving} onclick={closeEditor}>Cancel</button>
          <button class="primary" onclick={saveEvent} disabled={busy}>{editing ? 'Save changes' : 'Create'}</button>
        </div>
        {/if}
      </div>
    </div>
  {/if}
</section>

<style>
  .scope { border: 0; padding: 0; margin: 0 0 8px; display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: 13px; }
  .scope legend { margin-bottom: 4px; color: var(--color-text-secondary); }
  .calendar { display: flex; flex: 1; overflow: hidden; height: 100%; }
  .cal-side { width: 220px; background: var(--color-sidebar); border-right: 1px solid var(--color-border); display: flex; flex-direction: column; }
  .cal-side-head { padding: 12px 12px 8px; display: flex; flex-direction: column; gap: 8px; }
  .cal-side-head h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.6px; color: var(--color-text-secondary); margin: 0 0 4px; font-weight: 700; }
  .add-evt { background: var(--color-accent); color: var(--color-on-accent); border: none; padding: 7px 12px; border-radius: var(--radius-sm); font-weight: 600; font-size: 12px; cursor: pointer; }
  .add-evt:hover { background: var(--color-accent-hover); }
  .cal-actions { display: flex; gap: 6px; padding: 4px 8px; }
  .cal-act { flex: 1; padding: 5px 8px; border: 1px solid var(--color-border); background: var(--color-bg-secondary); color: var(--color-text); border-radius: 6px; font-size: 11px; font-weight: 600; cursor: pointer; }
  .cal-act:hover:not(:disabled) { border-color: var(--color-accent); color: var(--color-accent); }
  .cal-act:disabled { opacity: 0.4; cursor: default; }
  .cal-list { flex: 1; overflow-y: auto; padding: 4px 8px; }
  .cal-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 7px 8px; border: none; background: transparent; color: var(--color-text); border-radius: 6px; font-size: 13px; cursor: pointer; text-align: left; margin-bottom: 2px; }
  .cal-item input[type="checkbox"] { width: 14px; height: 14px; flex: 0 0 auto; margin: 0; accent-color: var(--color-accent); }
  .cal-item.checked { font-weight: 500; }
  .cal-row { display: flex; align-items: center; }
  .cal-row .cal-item { flex: 1; min-width: 0; }
  .cal-export { flex: none; display: inline-flex; padding: 6px; border: none; border-radius: 6px; background: transparent; color: var(--color-text-secondary); cursor: pointer; }
  .cal-export:hover:not(:disabled) { background: var(--color-hover); color: var(--color-text); }
  .cal-warn { background: var(--color-bg-secondary); color: var(--color-text-secondary); border-left: 3px solid var(--color-warn, #b58900); padding: 8px 18px; font-size: 12px; }
  .cal-item:hover { background: var(--color-hover); }
  .cal-dot { width: 10px; height: 10px; border-radius: 3px; flex: 0 0 auto; }
  .cal-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .empty { font-size: 12px; color: var(--color-text-secondary); padding: 8px; }
  .cal-import { padding: 10px; border-top: 1px solid var(--color-border); }
  .import-btn { position: relative; display: flex; align-items: center; gap: 8px; padding: 7px 10px; border: 1px dashed var(--color-border); border-radius: 6px; font-size: 12px; color: var(--color-text-secondary); cursor: pointer; font-weight: 500; }
  .import-btn:hover:not(.disabled) { border-color: var(--color-accent); color: var(--color-accent); }
  .import-btn:focus-within { outline: 2px solid var(--color-accent); outline-offset: 1px; }
  .import-btn.disabled { opacity: 0.4; cursor: default; }
  .import-btn input.vh { position: absolute; width: 1px; height: 1px; margin: 0; opacity: 0; overflow: hidden; }

  .cal-main { flex: 1; overflow: hidden; display: flex; flex-direction: column; background: var(--color-bg); }
  .offline-copy { margin: 0; padding: 6px 18px; font-size: 12px; text-align: center; color: var(--color-text-secondary, #666); background: var(--color-bg-secondary, #f3f3f3); border-bottom: 1px solid var(--color-border, #ddd); }
  .cal-top { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 10px 18px 10px 10px; border-bottom: 1px solid var(--color-border); }
  .list-toggle, .top-new { display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; padding: 0; border: none; border-radius: var(--radius-sm); background: transparent; color: var(--color-text); cursor: pointer; flex: none; }
  .list-toggle:hover, .top-new:hover:not(:disabled) { background: var(--color-hover); }
  .list-toggle[aria-expanded="true"] { background: color-mix(in srgb, currentColor 10%, transparent); }
  .top-new:disabled { opacity: 0.5; cursor: default; }
  .cal-nav { display: flex; align-items: center; gap: 6px; }
  .cal-nav button { display: inline-flex; align-items: center; justify-content: center; background: var(--color-bg-secondary); border: 1px solid var(--color-border); color: var(--color-text); width: 28px; height: 28px; padding: 0; border-radius: 6px; cursor: pointer; font-size: 14px; }
  .cal-nav button:hover { background: var(--color-hover); }
  .cal-nav button:nth-child(2) { width: auto; padding: 0 12px; font-size: 12px; font-weight: 500; }
  .cal-nav h3 { font-size: 15px; font-weight: 600; margin-left: 10px; }
  .cal-err { background: var(--danger-bg); color: var(--color-danger); padding: 10px 18px; font-size: 13px; display: flex; gap: 12px; align-items: center; justify-content: space-between; }
  .cal-err button { background: var(--color-danger); color: var(--color-on-danger); border: none; padding: 5px 10px; border-radius: 4px; font-size: 12px; }
  .weekdays { display: grid; grid-template-columns: repeat(7, 1fr); padding: 6px 12px 4px; border-bottom: 1px solid var(--color-border); }
  .wd { font-size: 11px; font-weight: 600; color: var(--color-text-secondary); text-transform: uppercase; letter-spacing: 0.4px; }
  .grid { flex: 1; overflow-y: auto; padding: 10px 12px 12px; display: grid; grid-template-columns: repeat(7, 1fr); grid-auto-rows: minmax(82px, 1fr); gap: 6px; }
  .cell { border: 1px solid var(--color-border); border-radius: 6px; padding: 6px 7px; cursor: pointer; transition: border-color .1s, background .1s; overflow: hidden; background: var(--color-bg); }
  .cell:hover { border-color: var(--color-accent); background: var(--color-hover); }
  .cell.out { background: transparent; }
  .cell.out .daynum { font-weight: 400; color: var(--color-text-muted); }
  .cell.today { border-color: var(--color-accent); background: var(--color-selected); }
  .cell-head { display: flex; justify-content: flex-end; }
  .daynum { font: inherit; font-size: 11px; font-weight: 600; color: var(--color-text-secondary); padding: 2px 6px; border-radius: 5px; border: none; background: transparent; cursor: pointer; }
  .daynum:disabled { cursor: default; }
  .cell.today .daynum { background: var(--color-accent); color: var(--color-on-accent); }
  .year { flex: 1; min-height: 0; overflow: auto; font-size: 11px; }
  .year-head, .year-body { display: grid; grid-template-columns: 28px repeat(12, minmax(66px, 1fr)); }
  .year-body { grid-auto-rows: minmax(22px, auto); }
  .year-head { position: sticky; top: 0; z-index: 1; background: var(--color-bg); font-weight: 700; color: var(--color-text-secondary); }
  .year-month { padding: 6px 4px; text-align: center; }
  .year-day { padding: 3px 4px; text-align: right; color: var(--color-text-secondary); }
  .year-cell { display: flex; align-items: center; gap: 3px; min-height: 22px; padding: 1px 3px; border: 1px solid var(--color-border); border-top: none; border-left: none; overflow: hidden; cursor: pointer; }
  .year-cell.weekend { background: color-mix(in srgb, currentColor 6%, transparent); }
  .year-cell.none { background: color-mix(in srgb, currentColor 3%, transparent); cursor: default; }
  .year-cell.today { outline: 2px solid var(--color-accent); outline-offset: -2px; }
  .year-cell:not(.none):hover { background: var(--color-selected); }
  .year-wd { flex: none; width: 9px; color: var(--color-text-secondary); font-size: 9px; }
  .year-ev { flex: 1; min-width: 0; text-align: left; border: none; border-radius: 3px; padding: 1px 4px; background: color-mix(in srgb, var(--color-accent) 30%, transparent); color: var(--color-text); font: inherit; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
  .year-ev:hover { background: var(--color-accent); color: var(--color-on-accent); }
  .year-more { flex: none; padding: 0 2px; border: none; border-radius: 3px; background: transparent; color: var(--color-text-secondary); font: inherit; font-size: 9px; cursor: pointer; }
  .year-more:hover { color: var(--color-accent); text-decoration: underline; }
  .year-cell.covered { justify-content: space-between; }
  .year-bar {
    z-index: 1;
    align-self: stretch;
    justify-self: start;
    margin: 1px 0 1px calc(12px + (100% - 28px) * var(--lane, 0) / var(--lanes, 1));
    width: calc((100% - 28px) / var(--lanes, 1));
    min-width: 0;
    padding: 2px 5px;
    border: none;
    border-radius: 4px;
    background: color-mix(in srgb, var(--color-accent) 38%, var(--color-bg));
    color: var(--color-text);
    font: inherit;
    font-size: 10px;
    font-weight: 600;
    line-height: 1.15;
    text-align: left;
    overflow: hidden;
    overflow-wrap: break-word;
    white-space: normal;
    cursor: pointer;
  }
  .year-bar:hover { background: var(--color-accent); color: var(--color-on-accent); }
  .chips { display: flex; flex-direction: column; gap: 2px; margin-top: 4px; }
  .chip { text-align: left; font-size: 11px; border: none; background: var(--color-selected); color: var(--color-text); padding: 3px 5px; border-radius: 4px; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chip:hover { background: var(--color-accent); color: var(--color-on-accent); }
  .chip.sel { outline: 2px solid var(--color-accent); }
  .more { align-self: flex-start; padding: 0 2px; border: none; border-radius: 3px; background: transparent; font: inherit; font-size: 10px; color: var(--color-text-secondary); cursor: pointer; }
  .more:hover { color: var(--color-accent); text-decoration: underline; }
  .chip-time { font-variant-numeric: tabular-nums; opacity: .75; margin-right: 3px; }
  .cal-mode { margin-left: auto; display: flex; gap: 0; }
  .cal-mode button { background: var(--color-bg-secondary); border: 1px solid var(--color-border); color: var(--color-text); padding: 4px 12px; font-size: 12px; cursor: pointer; }
  .cal-mode button:first-child { border-radius: 6px 0 0 6px; }
  .cal-mode button:last-child { border-radius: 0 6px 6px 0; border-left: none; }
  .cal-mode button.active { background: var(--color-accent); color: var(--color-on-accent); border-color: var(--color-accent); }
  .not-configured { margin: 40px auto; max-width: 420px; text-align: center; color: var(--color-text-secondary); font-size: 14px; line-height: 1.5; }
  .not-configured h3 { color: var(--color-text); font-size: 16px; margin-bottom: 8px; }

  .modal-back { position: fixed; inset: 0; background: rgba(0,0,0,0.4); z-index: 150; display: flex; align-items: center; justify-content: center; padding: 20px; }
  .modal { background: var(--color-bg); border-radius: 14px; padding: 18px 20px 14px; width: min(560px, 92vw); max-height: 90vh; overflow-y: auto; box-shadow: 0 18px 60px rgba(0,0,0,0.35); border: 1px solid var(--color-border); }
  .modal h4 { font-size: 15px; font-weight: 700; margin: 0 0 12px; }
  .modal label { display: block; margin-bottom: 10px; font-size: 12px; color: var(--color-text-secondary); font-weight: 600; }
  .modal label.chk { display: flex; align-items: center; gap: 8px; }
  .modal label.chk span { font-size: 13px; color: var(--color-text); }
  .modal label.chk input { display: inline-block; width: auto; margin: 0; }
  .modal select { display: block; width: 100%; margin-top: 4px; padding: 7px 8px; border: 1px solid var(--color-border); border-radius: 6px; font-size: 13px; background: var(--color-bg); color: var(--color-text); }
  .modal select:focus { outline: none; border-color: var(--color-accent); }
  .modal input, .modal textarea, .modal :global(input.ra-input) { display: block; width: 100%; margin-top: 4px; padding: 8px 10px; border: 1px solid var(--color-border); border-radius: 6px; font-size: 13px; background: var(--color-bg); color: var(--color-text); box-sizing: border-box; }
  .modal input:focus, .modal textarea:focus, .modal :global(input.ra-input:focus) { outline: none; border-color: var(--color-accent); }
  .modal .row { display: flex; gap: 10px; }
  .modal .row > label { flex: 1; }
  .repeat .every .inline { display: flex; align-items: center; gap: 6px; margin-top: 4px; }
  .repeat .every input { width: 72px; margin-top: 0; }
  .repeat .unit { font-size: 13px; font-weight: 400; color: var(--color-text); }
  .repeat .days { border: none; padding: 0; margin: -2px 0 10px; display: flex; flex-wrap: wrap; gap: 4px; }
  .repeat .days legend { font-size: 12px; font-weight: 600; color: var(--color-text-secondary); margin-bottom: 4px; padding: 0; }
  .modal .repeat label.day { display: inline-flex; align-items: center; margin: 0; position: relative; }
  .repeat .day input { position: absolute; opacity: 0; width: 100%; height: 100%; margin: 0; inset: 0; cursor: pointer; }
  .repeat .day span { display: inline-block; min-width: 40px; text-align: center; padding: 5px 0; border: 1px solid var(--color-border); border-radius: 6px; font-size: 12px; font-weight: 500; color: var(--color-text); background: var(--color-bg-secondary); }
  .repeat .day.on span { background: var(--color-accent); border-color: var(--color-accent); color: var(--color-on-accent); }
  .repeat .day input:focus-visible + span { outline: 2px solid var(--color-accent); outline-offset: 1px; }
  .custom-rule { font-size: 12px; color: var(--color-text-secondary); margin: -4px 0 10px; }
  .custom-rule code { font-size: 11px; background: var(--color-bg-secondary); padding: 1px 4px; border-radius: 4px; word-break: break-all; color: var(--color-text); }
  .actions { display: flex; gap: 8px; margin-top: 6px; }
  .actions .spacer { flex: 1; }
  .actions button { padding: 8px 14px; border-radius: 6px; font-size: 13px; font-weight: 500; cursor: pointer; border: 1px solid var(--color-border); background: var(--color-bg-secondary); color: var(--color-text); }
  .actions .primary { background: var(--color-accent); color: var(--color-on-accent); border-color: var(--color-accent); }
  .actions button:disabled { opacity: 0.5; cursor: default; }
  .actions .primary:hover { background: var(--color-accent-hover); }
  .actions .danger { background: transparent; color: var(--color-danger); border-color: var(--color-danger); }
  .actions .ghost { background: transparent; }
</style>
