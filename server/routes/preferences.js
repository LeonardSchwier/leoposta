import { Router } from 'express'
import { getSetting, setSetting } from '../lib/state.js'

const router = Router()

const PREFERENCES = {
  undoSendSeconds: { fallback: 30, valid: (v) => [0, 5, 10, 20, 30, 60].includes(v) },
  trackingProtection: { fallback: true, valid: (v) => typeof v === 'boolean' },
  linkProtection: { fallback: true, valid: (v) => typeof v === 'boolean' },
  authWarnings: { fallback: true, valid: (v) => typeof v === 'boolean' },
  safeView: { fallback: true, valid: (v) => typeof v === 'boolean' },
}

function current() {
  const out = {}
  for (const [name, { fallback }] of Object.entries(PREFERENCES)) {
    const v = getSetting(name)
    out[name] = v === null ? fallback : v
  }
  return out
}

router.get('/preferences', (req, res) => {
  res.json(current())
})

router.put('/preferences', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const names = Object.keys(body)
  if (names.length === 0) return res.status(400).json({ error: 'No preference given' })
  for (const name of names) {
    const spec = PREFERENCES[name]
    if (!spec) return res.status(400).json({ error: `Unknown preference: ${name}` })
    if (!spec.valid(body[name])) return res.status(400).json({ error: `Invalid value for ${name}` })
  }
  for (const name of names) setSetting(name, body[name])
  res.json({ success: true, ...current() })
})

export default router
