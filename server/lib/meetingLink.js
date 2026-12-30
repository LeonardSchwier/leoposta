const MAX_TEXT = 100_000
const MAX_LINK = 2_000
const MAX_LINKS = 200
const TRAILING = new Set([...'.,;:!?)]}'])

const within = (domain) => (host) => host === domain || host.endsWith(`.${domain}`)
const exactly = (...hosts) => (host) => hosts.includes(host)

const SERVICES = [
  { service: 'Teams', host: exactly('teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft', 'teams.microsoft.us', 'gov.teams.microsoft.us', 'dod.teams.microsoft.us'), path: /^\/(?:l\/meetup-join|meet)\/./ },
  { service: 'Zoom', host: (h) => within('zoom.us')(h) || within('zoomgov.com')(h), path: /^\/(?:j|w|s|my|wc|meeting\/register|webinar\/register)\/./ },
  { service: 'Google Meet', host: exactly('meet.google.com'), path: /^\/(?:[a-z]{3}-[a-z]{4}-[a-z]{3}$|lookup\/.)/ },
  { service: 'Webex', host: within('webex.com'), path: /^\/(?:(?:meet|join|m)\/.|(?:[^/]+\/)?(?:j\.php|wbxmjs\/))/ },
  { service: 'Jitsi', host: exactly('meet.jit.si', '8x8.vc'), path: /^\/./ },
]
const ANY_HOST = [
  { service: 'Nextcloud Talk', host: () => true, path: /^(?:\/[^/]+)?(?:\/index\.php)?\/call\/[a-z0-9]{8,32}\/?$/ },
]

function trimmed(link) {
  let end = link.length
  while (end && TRAILING.has(link[end - 1])) end--
  return link.slice(0, end)
}

function parsed(link) {
  let url
  try { url = new URL(link) } catch { return null }
  return url.protocol !== 'https:' || url.username || url.password || url.port ? null : { link, url }
}

function linksIn(texts, uris) {
  const out = []
  for (const uri of uris.slice(0, 20)) {
    if (!uri || uri.length > MAX_LINK || !/^https:\/\/[^\s<>"']+$/i.test(uri)) continue
    const link = parsed(uri)
    if (link) out.push(link)
  }
  const candidates = new Map()
  for (const text of texts.slice(0, 20 - out.length)) {
    const whole = String(text || '')
    const searched = whole.slice(0, MAX_TEXT)
    for (const m of searched.matchAll(/https:\/\/[^\s<>"']+/g)) {
      const cut = whole.length > searched.length && m.index + m[0].length === searched.length
      if (cut || m[0].length > MAX_LINK) continue
      const value = trimmed(m[0].replaceAll('&amp;', '&'))
      let link = candidates.get(value)
      if (link === undefined) {
        link = parsed(value)
        if (candidates.size < MAX_LINKS) candidates.set(value, link)
      }
      if (link) out.push(link)
      if (out.length >= MAX_LINKS) return out
    }
  }
  return out
}

export function findMeeting(texts, uris = []) {
  const links = linksIn(texts, uris)
  for (const services of [SERVICES, ANY_HOST]) {
    for (const { link, url } of links) {
      const match = services.find((s) => s.host(url.hostname) && s.path.test(url.pathname))
      if (match) return { url: link, service: match.service, host: url.host }
    }
  }
  return null
}
