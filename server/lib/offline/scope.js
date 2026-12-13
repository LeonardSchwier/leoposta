export const SCOPES = ['all', '12m', '3m']
export const DEFAULT_SCOPE = { scope: 'all', skip: [] }
const MAX_SKIP = 500
const MAX_PATH = 500
const MONTHS = { '12m': 12, '3m': 3 }

const isInbox = (p) => String(p).toUpperCase() === 'INBOX'

export function normalizeScope(value) {
  if (!value || typeof value !== 'object') return null
  if (!SCOPES.includes(value.scope)) return null
  const raw = value.skip === undefined ? [] : value.skip
  if (!Array.isArray(raw) || raw.length > MAX_SKIP) return null
  if (!raw.every((p) => typeof p === 'string' && p.length > 0 && p.length <= MAX_PATH)) return null
  const skip = [...new Set(raw.filter((p) => !isInbox(p)))].sort()
  return { scope: value.scope, skip }
}

export function sinceOf(scope, now = new Date()) {
  const months = MONTHS[scope]
  if (!months) return null
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  d.setUTCMonth(d.getUTCMonth() - months)
  return d
}

export function isCopied(config, folderPath) {
  return isInbox(folderPath) || !config.skip.includes(folderPath)
}
