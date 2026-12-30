export interface Person { role: string, email: string, name: string }

interface Addressed { from?: string, fromAddress?: string, to?: string[], cc?: string[], bcc?: string[] }

export function peopleOf(msg: Addressed): Person[] {
  const sender = msg.from && msg.from !== msg.fromAddress ? msg.from : ''
  const all: Person[] = [
    { role: 'From', email: msg.fromAddress ?? '', name: sender },
    ...(['To', 'Cc', 'Bcc'] as const).flatMap((role) =>
      (msg[role.toLowerCase() as 'to' | 'cc' | 'bcc'] ?? []).map((email) => ({ role, email, name: '' }))),
  ]
  const seen = new Set<string>()
  return all.filter((p) => {
    if (typeof p.email !== 'string') return false
    const key = p.email.toLowerCase()
    if (!key.includes('@') || seen.has(key)) return false
    seen.add(key)
    return true
  })
}
