import { Router } from 'express'
import { Resolver } from 'node:dns/promises'
import { lookupSettings, mailDomain } from '../lib/autoconfig.js'

const router = Router()
const DATABASE = process.env.LEOPOSTA_AUTOCONFIG_URL || 'https://autoconfig.thunderbird.net/v1.1/'
const TIMEOUT_MS = 5000
const MAX_BYTES = 200_000

async function fetchConfig(domain) {
  const res = await fetch(new URL(encodeURIComponent(domain), DATABASE), { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`The settings database answered ${res.status}`)
  const chunks = []
  let size = 0
  for await (const chunk of res.body) {
    size += chunk.length
    if (size > MAX_BYTES) throw new Error('The settings database sent too much')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

router.post('/autoconfig', async (req, res) => {
  const email = req.body?.email
  if (!mailDomain(email)) return res.status(400).json({ error: 'Enter a complete email address first.' })
  const resolver = new Resolver({ timeout: 3000, tries: 1 })
  try {
    const settings = await lookupSettings(email, {
      fetchConfig,
      resolveSrv: (name) => resolver.resolveSrv(name),
      resolveMx: (name) => resolver.resolveMx(name),
    })
    res.json({ settings })
  } catch (err) {
    console.error('[autoconfig] lookup failed:', err?.code || err?.name)
    res.status(502).json({ error: 'The server settings could not be looked up. Check the connection, or enter them yourself.' })
  }
})

export default router
