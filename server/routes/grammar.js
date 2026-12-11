import { Router } from 'express'
import { getSetting } from '../lib/state.js'
import { checkGrammar, DEFAULT_GRAMMAR_PORT, MAX_GRAMMAR_TEXT, GrammarError } from '../lib/grammar.js'

const router = Router()

router.post('/grammar/check', async (req, res) => {
  if (getSetting('grammarCheck') !== true) return res.status(409).json({ error: 'Grammar check is switched off in Preferences' })
  const body = req.body && typeof req.body === 'object' ? req.body : {}
  if (typeof body.text !== 'string') return res.status(400).json({ error: 'Text is required' })
  if (body.text.length > MAX_GRAMMAR_TEXT) return res.status(413).json({ error: `Text is longer than ${MAX_GRAMMAR_TEXT} characters` })
  const stored = getSetting('grammarPort')
  const port = stored === null ? DEFAULT_GRAMMAR_PORT : stored
  try {
    res.json({ matches: await checkGrammar({ text: body.text, lang: body.lang, port }) })
  } catch (e) {
    if (e instanceof GrammarError) return res.status(e.status).json({ error: e.message })
    throw e
  }
})

export default router
