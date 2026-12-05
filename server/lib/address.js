export function normalizeFlags(flags) {
  if (Array.isArray(flags)) return flags
  if (flags instanceof Set) return [...flags]
  if (flags && typeof flags === 'object') return Object.keys(flags).filter(k => flags[k])
  return []
}

export function parseAddr(str) {
  if (!str) return { name: '', address: '' }
  const m = str.match(/^"([^"]*)"?\s*<([^>]+)>/i)
  if (m) return { name: m[1] || '', address: m[2].trim() }
  const plain = str.match(/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i)
  if (plain) return { name: '', address: str.trim() }
  const t = str.trimEnd()
  let cut = t.length
  while (cut > 0 && !/\s/.test(t[cut - 1])) cut--
  if (cut > 0 && /^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(t.slice(cut))) {
    return { name: t.slice(0, cut).trim(), address: t.slice(cut) }
  }
  if (str.includes('@')) return { name: '', address: str.trim() }
  return { name: str.trim(), address: '' }
}

export function parseFromAddr(fromField) {
  if (!fromField) return { name: '', address: '' }
  if (typeof fromField === 'string') return parseAddr(fromField)
  if (fromField.address) return { name: fromField.name || '', address: fromField.address }
  if (fromField[0]) return parseFromAddr(fromField[0])
  return { name: '', address: '' }
}

export function messageDate(msg) {
  return toISO(msg?.envelope?.date || msg?.internalDate || msg?.date)
}

export function toISO(d) {
  if (!d) return new Date().toISOString()
  if (d instanceof Date && !isNaN(d.getTime())) return d.toISOString()
  const t = new Date(d).getTime()
  if (!isNaN(t)) return new Date(t).toISOString()
  return new Date().toISOString()
}

export function extractAddrs(field) {
  if (!field) return []
  if (typeof field === 'string') return [field]
  if (Array.isArray(field)) {
    return field.map(f => {
      if (typeof f === 'string') return f
      if (f.address) return f.address
      return f
    }).filter(Boolean)
  }
  if (field.address) return [field.address]
  return [field]
}
