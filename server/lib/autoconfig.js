import { domainToASCII } from 'node:url'

const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/
const MAX_XML = 200_000

export function mailDomain(email) {
  if (typeof email !== 'string') return ''
  const parts = email.trim().split('@')
  if (parts.length !== 2 || !parts[0] || /[\s/?#:\\]/.test(parts[1])) return ''
  const domain = domainToASCII(parts[1].toLowerCase())
  return HOST.test(domain) ? domain : ''
}

function server(host, port, tls) {
  const name = String(host || '').trim().toLowerCase().replace(/\.$/, '')
  const number = Number(port)
  return HOST.test(name) && Number.isInteger(number) && number > 0 && number < 65536 ? { host: name, port: number, tls } : null
}

function between(text, open, close) {
  const start = text.indexOf(open)
  if (start === -1) return ''
  const end = text.indexOf(close, start + open.length)
  return end === -1 ? '' : text.slice(start + open.length, end).trim()
}

function withoutComments(xml) {
  const [head, ...rest] = xml.split('<!--')
  return head + rest.map((part) => {
    const end = part.indexOf('-->')
    return end === -1 ? '' : part.slice(end + 3)
  }).join('')
}

function takesPassword(block) {
  const methods = block.split('<authentication>').slice(1).map((m) => m.slice(0, 40).toLowerCase())
  return !methods.length || methods.some((m) => m.startsWith('password') || m.startsWith('plain'))
}

function firstServer(xml, element, type) {
  for (const chunk of xml.split(`<${element} `).slice(1)) {
    const end = chunk.indexOf(`</${element}>`)
    if (end === -1) continue
    const block = chunk.slice(0, end)
    if (!block.slice(0, block.indexOf('>')).includes(`type="${type}"`)) continue
    const socket = between(block, '<socketType>', '</socketType>').toUpperCase()
    if ((socket !== 'SSL' && socket !== 'STARTTLS') || !takesPassword(block)) continue
    const found = server(between(block, '<hostname>', '</hostname>'), between(block, '<port>', '</port>'), socket === 'SSL')
    if (found) return { ...found, user: between(block, '<username>', '</username>') }
  }
  return null
}

export function fromXml(xml, email) {
  const text = withoutComments(String(xml || '').slice(0, MAX_XML))
  const imap = firstServer(text, 'incomingServer', 'imap')
  const smtp = firstServer(text, 'outgoingServer', 'smtp')
  if (!imap || !smtp) return null
  const username = imap.user === '%EMAILLOCALPART%' ? email.slice(0, email.indexOf('@')) : email
  const plain = ({ host, port, tls }) => ({ host, port, tls })
  return { imap: plain(imap), smtp: plain(smtp), username }
}

const ABSENT = new Set(['ENOTFOUND', 'ENODATA'])

async function records(lookup, name, failures) {
  try {
    return await lookup(name)
  } catch (e) {
    if (!ABSENT.has(e?.code)) failures.push(e)
    return []
  }
}

async function fromSrv(domain, resolveSrv, failures) {
  const best = async (service, tls) => {
    const found = await records(resolveSrv, `${service}._tcp.${domain}`, failures)
    const ordered = [...found].sort((a, b) => a.priority - b.priority || b.weight - a.weight)
    return ordered.map((r) => server(r.name, r.port, tls)).find(Boolean) ?? null
  }
  const [imaps, imapStart, submissions, submission] = await Promise.all([best('_imaps', true), best('_imap', false), best('_submissions', true), best('_submission', false)])
  const imap = imaps ?? imapStart
  const smtp = submissions ?? submission
  return imap && smtp ? { imap, smtp } : null
}

async function fromDatabase(domain, email, fetchConfig, failures) {
  try {
    const xml = await fetchConfig(domain)
    return xml ? fromXml(xml, email) : null
  } catch (e) {
    failures.push(e)
    return null
  }
}

async function fromExchanger(domain, email, deps, failures) {
  const [exchanger] = [...await records(deps.resolveMx, domain, failures)].sort((a, b) => a.priority - b.priority)
  const labels = String(exchanger?.exchange || '').toLowerCase().replace(/\.$/, '').split('.')
  for (const length of [2, 3]) {
    if (labels.length < length) break
    const base = labels.slice(-length).join('.')
    if (base === domain || !HOST.test(base)) continue
    const found = await fromDatabase(base, email, deps.fetchConfig, failures)
    if (found) return found
  }
  return null
}

const within = (host, domain) => host === domain || host.endsWith(`.${domain}`)

export async function lookupSettings(address, deps) {
  const domain = mailDomain(address)
  if (!domain) return null
  const email = address.trim()
  const failures = []
  const result = (found, source) => ({
    imap: found.imap,
    smtp: found.smtp,
    username: found.username ?? email,
    source,
    elsewhere: [...new Set([found.imap.host, found.smtp.host])].filter((h) => !within(h, domain)),
  })
  const listed = await fromDatabase(domain, email, deps.fetchConfig, failures)
  if (listed) return result(listed, 'database')
  const announced = await fromSrv(domain, deps.resolveSrv, failures)
  if (announced) return result(announced, 'dns')
  const hosted = await fromExchanger(domain, email, deps, failures)
  if (hosted) return result(hosted, 'mx')
  if (failures.length) throw failures[0]
  return null
}
