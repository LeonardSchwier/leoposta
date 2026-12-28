export function messageRange(exists, limitN, offsetN = 0, ascending = false) {
  if (ascending) {
    const start = offsetN + 1
    return { empty: start > exists, start, end: Math.min(exists, offsetN + limitN) }
  }
  const end = exists - offsetN
  if (end <= 0) return { empty: true, start: 1, end: 0 }
  const start = Math.max(1, end - limitN + 1)
  return { empty: false, start, end }
}
