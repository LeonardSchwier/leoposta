import { MailInputError } from './mailBuild.js'

export const MAX_ALIASES = 30
export const ACCOUNT_COLORS = ['blue', 'green', 'orange', 'purple', 'red', 'teal', 'pink', 'brown']
export const cleanColor = (value) => (ACCOUNT_COLORS.includes(value) ? value : '')
const ADDRESS = /^[^\s@<>,;:"()[\]\\]{1,64}@[^\s@<>,;:"()[\]\\]{1,190}$/
const DOMAIN = /^(?=.{3,190}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}$/

const lower = (v) => String(v || '').toLowerCase()
const oneLine = (v) => String(v || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200)

export function cleanAliases(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const entry of list) {
    const email = typeof entry?.email === 'string' ? entry.email.trim() : ''
    if (!ADDRESS.test(email) || seen.has(lower(email))) continue
    seen.add(lower(email))
    out.push({ email, name: oneLine(entry.name) })
    if (out.length === MAX_ALIASES) break
  }
  return out
}

function parseCatchAll(value) {
  const domains = new Set()
  if (value != null && typeof value !== 'string') return { invalid: 'Expected one domain per line', domains }
  for (const line of (value ?? '').split(/\r?\n/)) {
    const entry = line.trim()
    if (!entry) continue
    const domain = lower(entry).replace(/^@/, '')
    if (!DOMAIN.test(domain)) return { invalid: entry, domains: new Set() }
    domains.add(domain)
  }
  return { domains }
}

export function cleanCatchAll(value) {
  return [...parseCatchAll(value).domains].join('\n')
}

export function senderOf(acct, from) {
  const own = { name: acct.name || acct.email, address: acct.email }
  const wanted = typeof from === 'string' ? from.trim() : ''
  if (!wanted || lower(wanted) === lower(acct.email)) return own
  const alias = cleanAliases(acct.aliases).find((a) => lower(a.email) === lower(wanted))
  if (alias) return { name: alias.name || own.name, address: alias.email }
  if (ADDRESS.test(wanted) && parseCatchAll(acct.catchAll).domains.has(lower(wanted.split('@')[1]))) return { name: own.name, address: wanted }
  throw new MailInputError('from', 'This is not one of the sender addresses of the account.', 'unknown_sender')
}

export function senderProblem({ aliases, catchAll, color } = {}) {
  if (color !== undefined && color !== null && color !== '' && !cleanColor(color)) return 'Not a known account colour'
  if (Array.isArray(aliases)) {
    if (aliases.length > MAX_ALIASES) return `At most ${MAX_ALIASES} sender addresses`
    const bad = aliases.find((a) => !cleanAliases([a]).length)
    if (bad) return `Not a valid sender address: ${oneLine(bad?.email)}`
  }
  const { invalid } = parseCatchAll(catchAll)
  if (invalid) return `Not a valid catch-all domain: ${oneLine(invalid)}`
  return null
}
