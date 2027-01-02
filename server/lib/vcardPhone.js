export function vcardPhone(raw) {
  return raw.trim().replace(/^tel:/i, '').replace(/\\([\\,;])/g, '$1')
}
