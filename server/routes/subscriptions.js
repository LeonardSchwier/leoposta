import crypto from 'node:crypto'
import { Router } from 'express'
import { state, saveSubscriptions } from '../lib/state.js'
import { boundToMs } from '../lib/ics.js'
import {
  normalizeUrl, cleanName, calendarName, downloadCalendar, subscribedEvents, createSubscriptionCache, SubscriptionError, MAX_SUBSCRIPTIONS
} from '../lib/subscriptions.js'

const router = Router()
const cache = createSubscriptionCache()
const MAX_RANGE_MS = 400 * 86_400_000
const UNKNOWN = 'This subscription does not exist any more.'

const shown = ({ id, name, url }) => ({ id, name, host: new URL(url).host })
const find = (id) => state.subscriptions.find((s) => s.id === id)

function refusal(url) {
  if (state.subscriptions.some((s) => s.url === url)) return 'You are already subscribed to this calendar.'
  if (state.subscriptions.length >= MAX_SUBSCRIPTIONS) return `At most ${MAX_SUBSCRIPTIONS} calendars can be subscribed to.`
  return ''
}

router.get('/calendar/subscriptions', (req, res) => {
  res.json({ subscriptions: state.subscriptions.map(shown) })
})

router.post('/calendar/subscriptions', async (req, res) => {
  let url
  try { url = normalizeUrl(req.body?.url) } catch (err) { return res.status(400).json({ error: err.message }) }
  const early = refusal(url)
  if (early) return res.status(409).json({ error: early })
  let ics
  try { ics = await downloadCalendar(url) } catch (err) {
    if (!(err instanceof SubscriptionError)) throw err
    return res.status(422).json({ error: err.message })
  }
  const late = refusal(url)
  if (late) return res.status(409).json({ error: late })
  const record = { id: crypto.randomUUID(), url, name: cleanName(req.body?.name) || calendarName(ics) || new URL(url).host }
  saveSubscriptions([...state.subscriptions, record])
  cache.prime(record.id, ics)
  res.json({ subscription: shown(record) })
})

router.patch('/calendar/subscriptions/:id', (req, res) => {
  const record = find(req.params.id)
  if (!record) return res.status(404).json({ error: UNKNOWN })
  const name = cleanName(req.body?.name)
  if (!name) return res.status(400).json({ error: 'Enter a name.' })
  const renamed = { ...record, name }
  saveSubscriptions(state.subscriptions.map((s) => (s === record ? renamed : s)))
  res.json({ subscription: shown(renamed) })
})

router.delete('/calendar/subscriptions/:id', (req, res) => {
  if (!find(req.params.id)) return res.status(404).json({ error: UNKNOWN })
  saveSubscriptions(state.subscriptions.filter((s) => s.id !== req.params.id))
  cache.drop(req.params.id)
  res.json({ success: true })
})

router.get('/calendar/subscriptions/:id/events', async (req, res) => {
  const record = find(req.params.id)
  if (!record) return res.status(404).json({ error: UNKNOWN })
  const start = boundToMs(req.query.start)
  const end = boundToMs(req.query.end, true)
  if (!(end - start > 0 && end - start <= MAX_RANGE_MS)) return res.status(400).json({ error: 'start and end are required' })
  try {
    const { ics, warning } = await cache.read(record)
    const { events, truncated } = subscribedEvents(ics, start, end)
    const notes = [warning && `${warning} Showing the last copy.`, truncated && 'Too many events: not all of them are shown.'].filter(Boolean)
    res.json({ events, ...(notes.length ? { warning: `${record.name}: ${notes.join(' ')}` } : {}) })
  } catch (err) {
    if (!(err instanceof SubscriptionError)) console.error('[subscriptions] reading failed:', err?.message)
    res.status(502).json({ error: `${record.name}: ${err instanceof SubscriptionError ? err.message : 'The calendar cannot be read.'}` })
  }
})

export default router
