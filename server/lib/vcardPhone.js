// CardDAV providers can return text escapes even for telephone URIs.
// Match editor rows by the same displayed value as the server response.
export function vcardPhone(raw) {
  return raw.trim().replace(/^tel:/i, '').replace(/\\([\\,;])/g, '$1')
}
