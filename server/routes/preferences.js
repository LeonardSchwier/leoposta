import { Router } from 'express'
import { getSetting, setSetting } from '../lib/state.js'
import { validGrammarPort, DEFAULT_GRAMMAR_PORT } from '../lib/grammar.js'

const router = Router()

const MAX_DIR = 4096

function absoluteDir(v) {
  if (typeof v !== 'string' || v.length > MAX_DIR) return false
  if (v === '') return true
  for (let i = 0; i < v.length; i++) if (v.charCodeAt(i) < 0x20) return false
  return v.startsWith('/') || /^[A-Za-z]:[\\/]/.test(v)
}

const DATE_LOCALES = ['auto', 'de-DE', 'de-AT', 'de-CH', 'en-GB', 'en-US', 'fr-FR', 'es-ES', 'it-IT', 'nl-NL', 'sv-SE']

const PREFERENCES = {
  dateLocale: { fallback: 'auto', valid: (v) => DATE_LOCALES.includes(v) },
  undoSendSeconds: { fallback: 30, valid: (v) => [0, 5, 10, 20, 30, 60].includes(v) },
  trackingProtection: { fallback: true, valid: (v) => typeof v === 'boolean' },
  linkProtection: { fallback: true, valid: (v) => typeof v === 'boolean' },
  authWarnings: { fallback: true, valid: (v) => typeof v === 'boolean' },
  safeView: { fallback: true, valid: (v) => typeof v === 'boolean' },
  conversationView: { fallback: false, valid: (v) => typeof v === 'boolean' },
  downloadAsk: { fallback: true, valid: (v) => typeof v === 'boolean' },
  downloadDir: { fallback: '', valid: absoluteDir },
  spellcheck: { fallback: true, valid: (v) => typeof v === 'boolean' },
  spellLang: { fallback: 'auto', valid: (v) => ['auto', 'de', 'en'].includes(v) },
  grammarCheck: { fallback: false, valid: (v) => typeof v === 'boolean' },
  keyLookup: { fallback: false, valid: (v) => typeof v === 'boolean' },
  grammarPort: { fallback: DEFAULT_GRAMMAR_PORT, valid: validGrammarPort },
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
