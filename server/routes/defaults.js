import { Router } from 'express'
import { getSetting, setSetting, resolveAccount, state } from '../lib/state.js'

const router = Router()
const NAMES = ['calendar', 'addressBook']
const MAX_URI = 1024

function all() {
  const v = getSetting('collectionDefaults')
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
}

function forAccount(acct) {
  const mine = all()[acct.id] || {}
  return { calendar: typeof mine.calendar === 'string' ? mine.calendar : '', addressBook: typeof mine.addressBook === 'string' ? mine.addressBook : '' }
}

router.get('/defaults', (req, res) => {
  const acct = resolveAccount(req)
  if (!acct) return res.status(404).json({ error: 'No account configured' })
  res.json(forAccount(acct))
})

router.put('/defaults', (req, res) => {
  const acct = resolveAccount(req)
  if (!acct) return res.status(404).json({ error: 'No account configured' })
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
  const names = Object.keys(body)
  if (!names.length) return res.status(400).json({ error: 'No default given' })
  for (const name of names) {
    if (!NAMES.includes(name)) return res.status(400).json({ error: `Unknown default: ${name}` })
    if (typeof body[name] !== 'string' || body[name].length > MAX_URI) return res.status(400).json({ error: `Invalid value for ${name}` })
  }
  const live = new Set(state.accounts.map((a) => a.id))
  const next = {}
  for (const [id, v] of Object.entries(all())) if (live.has(id)) next[id] = v
  next[acct.id] = { ...forAccount(acct), ...Object.fromEntries(names.map((n) => [n, body[n]])) }
  setSetting('collectionDefaults', next)
  res.json({ success: true, ...forAccount(acct) })
})

export default router
