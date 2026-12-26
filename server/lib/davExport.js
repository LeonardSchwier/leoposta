import { hrefKey } from './dav.js'

export function missingEntries(listed, received) {
  const sent = new Set(received.map((entry) => hrefKey(entry.href)))
  return listed.filter((href) => !sent.has(hrefKey(href)))
}

export function refuseExport(res, missing, found, what) {
  if (missing > 0) {
    res.status(502).json({ error: `The server did not send ${missing} of the entries, so nothing was exported` })
    return true
  }
  if (found === 0) {
    res.status(404).json({ error: `This ${what} is empty` })
    return true
  }
  return false
}
