export function splitRecipients(value: string): string[] {
  const out: string[] = []
  for (const s of segments(value).parts) pushSegment(out, s)
  return out
}

export function segments(value: string): { parts: string[]; open: boolean; quoted: boolean } {
  const parts: string[] = []
  let cur = ''
  let quoted = false
  let angle = false
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === '\\' && quoted && i + 1 < value.length) { cur += ch + value[++i]; continue }
    if (ch === '"') quoted = !quoted
    else if (!quoted && ch === '<') angle = true
    else if (!quoted && ch === '>') angle = false
    if (!quoted && !angle && (ch === ',' || ch === ';')) { parts.push(cur); cur = ''; continue }
    cur += ch
  }
  parts.push(cur)
  return { parts, open: quoted || angle, quoted }
}

function pushSegment(out: string[], segment: string) {
  const s = segment.trim()
  if (!s) return
  const words = s.split(/\s+/)
  if (!/[<"]/.test(s) && words.length > 1 && words.every((w) => w.includes('@'))) out.push(...words)
  else out.push(s)
}

export function recipientAddress(recipient: string): string {
  const t = recipient.trimEnd()
  if (t.endsWith('>')) {
    const open = t.indexOf('<', t.lastIndexOf('>', t.length - 2) + 1)
    if (open >= 0 && open < t.length - 1) return t.slice(open + 1, -1).trim()
  }
  return recipient.trim()
}
